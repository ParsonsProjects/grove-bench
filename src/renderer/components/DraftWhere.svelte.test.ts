import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import DraftWhere from './DraftWhere.svelte';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';

const settle = () => new Promise((r) => setTimeout(r, 0));

// jsdom has no Web Animations. The picker flies in and out, so stand in an
// animation that finishes on the next tick, or a closed picker never leaves.
const realAnimate = Element.prototype.animate;
function finishingAnimation(): Animation {
  let onfinish: (() => void) | null = null;
  return {
    cancel() {},
    currentTime: 0,
    get onfinish() { return onfinish; },
    set onfinish(fn) { onfinish = fn; setTimeout(() => onfinish?.(), 0); },
  } as unknown as Animation;
}

beforeEach(async () => {
  vi.clearAllMocks();
  Element.prototype.animate = finishingAnimation;
  store.repos = ['/repo/one', '/repo/two'];
  store.sessions = [];
  store.activeSessionId = null;
  agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: { permissionModes: true }, isDefault: true }];
  agentsStore.loaded = true;
  mockGroveBench.getAdapterControls.mockResolvedValue([]);
  mockGroveBench.listBranches.mockResolvedValue(['main']);
  mockGroveBench.listOpenPrs.mockResolvedValue([]);
  draftStore.discard();
  draftStore.open('/repo/one');
  await settle();
});

afterEach(() => {
  cleanup();
  Element.prototype.animate = realAnimate;
  draftStore.discard();
  store.repos = [];
  agentsStore.list = [];
  agentsStore.loaded = false;
});

describe('DraftWhere', () => {
  it('closes on a click outside or Escape, with no Done button', async () => {
    render(DraftWhere);
    const where = screen.getByTitle(/Where this thread runs/);
    const picker = () => screen.queryByRole('dialog', { name: 'Where this thread runs' });

    await fireEvent.click(where);
    expect(picker()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
    await fireEvent.click(document.body);
    await waitFor(() => expect(picker()).not.toBeInTheDocument());

    await fireEvent.click(where);
    expect(picker()).toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(picker()).not.toBeInTheDocument());
  });

  it('lets the one project left be picked when the draft\'s own was removed', async () => {
    store.repos = ['/repo/two'];
    render(DraftWhere);
    await fireEvent.click(screen.getByTitle(/Where this thread runs/));
    await fireEvent.click(screen.getByRole('button', { name: /^Project one/ }));
    await fireEvent.click(await screen.findByRole('button', { name: 'two' }));
    expect(draftStore.draft?.repoPath).toBe('/repo/two');
  });

  it('says what sending will do, and lets the project and branch be changed', async () => {
    render(DraftWhere);
    await fireEvent.click(screen.getByRole('button', { name: 'Where this thread runs: one, new branch' }));
    const popup = screen.getByRole('dialog', { name: 'Where this thread runs' });
    expect(popup).toHaveTextContent('Works on a new branch from main, in a separate copy, named from your message.');

    await fireEvent.click(within(popup).getByRole('button', { name: /^Project one/ }));
    await fireEvent.click(within(popup).getByRole('button', { name: 'two' }));
    expect(draftStore.draft?.repoPath).toBe('/repo/two');
    expect(popup).toBeInTheDocument();

    await fireEvent.click(within(popup).getByRole('button', { name: 'Project folder' }));
    expect(popup).toHaveTextContent('Works in the project folder itself, on the branch it has checked out.');
    expect(screen.getByRole('button', { name: 'Where this thread runs: two, project folder' })).toBeInTheDocument();
  });

  it('ticks the other projects it works in, which need a branch of its own', async () => {
    render(DraftWhere);
    await fireEvent.click(screen.getByTitle(/Where this thread runs/));
    const line = screen.getByTestId('draft-linked');
    await fireEvent.click(within(line).getByRole('button', { name: /^Also works in none/ }));
    await fireEvent.click(within(line).getByRole('checkbox', { name: 'two' }));
    expect(draftStore.draft?.linkedRepos).toEqual(['/repo/two']);
    expect(within(line).getByRole('checkbox', { name: 'two' })).toBeChecked();
    expect(screen.getByTitle(/also in two/)).toHaveTextContent('+1');

    await fireEvent.click(screen.getByRole('button', { name: 'Project folder' }));
    expect(within(line).queryByRole('button', { name: /^Also works in/ })).toBeNull();
    expect(line).toHaveTextContent('Also works in none');
  });

  it('tells projects whose folders have the same name apart', async () => {
    store.repos = ['/repo/one', '/work/api', '/play/api'];
    render(DraftWhere);
    await fireEvent.click(screen.getByTitle(/Where this thread runs/));
    await fireEvent.click(within(screen.getByTestId('draft-linked')).getAllByRole('button')[0]);
    expect(screen.getAllByRole('checkbox').map((o) => o.textContent?.trim())).toEqual(['work/api', 'play/api']);
  });

  it('keeps the keyboard on the Project line once one is picked', async () => {
    render(DraftWhere);
    await fireEvent.click(screen.getByTitle(/Where this thread runs/));
    const popup = screen.getByRole('dialog', { name: 'Where this thread runs' });
    await fireEvent.click(within(popup).getByRole('button', { name: /^Project one/ }));
    const two = within(popup).getByRole('button', { name: 'two' });
    two.focus();
    await fireEvent.click(two);
    await waitFor(() => expect(within(popup).getByRole('button', { name: /^Project two/ })).toHaveFocus());
  });
});
