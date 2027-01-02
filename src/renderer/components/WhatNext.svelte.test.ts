import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import WhatNext from './WhatNext.svelte';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { linkedStore } from '../stores/linked.svelte.js';
import { checkoutId } from '../../shared/checkout-id.js';

const ID = 's1';
const reply = { kind: 'text', id: 't', text: 'All done' };
const shown = () => screen.queryByTestId('what-next');

beforeEach(() => {
  store.sessions = [{ id: ID, branch: 'feat', repoPath: '/repo', status: 'running' }] as never;
  store.activeSessionId = ID;
  messageStore.messagesBySession = { [ID]: [reply] } as never;
  gitStatusStore.statusBySession = { [ID]: { entries: [], changed: [{ filePath: 'a.ts', committed: true }, { filePath: 'b.ts', uncommitted: true }] } } as never;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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

  describe('with linked projects', () => {
    const status = (repoPath: string, uncommitted: number | null) => ({ repoPath, path: `/wt${repoPath}`, uncommitted }) as never;
    const press = async (name: string) => {
      render(WhatNext, { sessionId: ID });
      await fireEvent.click(screen.getByRole('button', { name }));
      expect(messageStore.getActiveTab(ID)).toBe('changes');
      return linkedStore.shown(ID);
    };
    beforeEach(() => {
      store.sessions = [{ ...store.sessions[0], linkedRepos: ['/api', '/web', '/docs'] }];
      vi.spyOn(linkedStore, 'get').mockReturnValue([status('/api', null), status('/web', 3), status('/docs', 2)]);
      linkedStore.show(ID, null);
    });
    afterEach(() => linkedStore.forget(ID));

    it("counts their files not committed too, as the header does, and opens the thread's own first", async () => {
      linkedStore.show(ID, '/api');
      expect(await press('Look at 7 changed files')).toBeNull();
    });

    it('opens the first with changes when the thread has none of its own', async () => {
      gitStatusStore.statusBySession = { [ID]: { entries: [], changed: [] } };
      expect(await press('Look at 5 changed files')).toBe('/web');
    });

    it('stays on the project picked while that has changes', async () => {
      linkedStore.show(ID, '/docs');
      expect(await press('Look at 7 changed files')).toBe('/docs');
    });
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

  it("offers the branch's next step, which opens the PR tab", async () => {
    next('push');
    render(WhatNext, { sessionId: ID });
    await fireEvent.click(screen.getByRole('button', { name: 'Push…' }));
    expect(messageStore.getActiveTab(ID)).toBe('pr');
    // It's on show there now.
    expect(screen.queryByRole('button', { name: 'Push…' })).toBeNull();
  });

  it.each([['auto-merge', false], ['tidy', true]] as const)('leaves out %s, which needs nothing from you or is what Done is for', (action, actionable) => {
    next(action, actionable);
    render(WhatNext, { sessionId: ID });
    expect(screen.getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Look at 2 changed files']);
  });

  it("offers a linked project's next step by name, and opens the PR tab on it", async () => {
    store.sessions = [{ ...store.sessions[0], linkedRepos: ['/code/billing'] }];
    const linked = checkoutId(ID, '/code/billing');
    const nothing = prStore.branchShip(ID);
    vi.spyOn(prStore, 'branchShip').mockImplementation((id) => (id !== linked ? nothing : {
      ...nothing,
      track: { steps: [], stage: { icon: 'branch', state: 'todo' }, summary: '', actionable: true, next: { step: 'push', headline: '1 commit not pushed', action: 'push', tone: 'act' } },
    } as never));
    render(WhatNext, { sessionId: ID });
    await fireEvent.click(screen.getByRole('button', { name: 'billing: Push…' }));
    expect(messageStore.getActiveTab(ID)).toBe('pr');
    expect(linkedStore.shown(ID)).toBe('/code/billing');
    linkedStore.forget(ID);
  });
});
