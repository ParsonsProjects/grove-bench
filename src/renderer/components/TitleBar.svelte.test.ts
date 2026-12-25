import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';

import { mockGroveBench } from '../__mocks__/setup.js';
import TitleBar from './TitleBar.svelte';
import FirstSteps from './FirstSteps.svelte';
import { helpStore } from '../stores/help.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { panelStore } from '../stores/panels.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  helpStore.close();
  store.repos = [];
  store.sessions = [];
  store.activeSessionId = null;
  boardStore.open = false;
  if (panelStore.isCollapsed('sidebar')) panelStore.toggle('sidebar');
});

describe('TitleBar', () => {
  it('asks main whether the window is maximized once a resize settles, not per event', async () => {
    vi.useFakeTimers();
    const isMaximized = mockGroveBench.winIsMaximized;
    isMaximized.mockClear();
    render(TitleBar);
    expect(isMaximized).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 20; i++) {
      window.dispatchEvent(new Event('resize'));
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(isMaximized).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(150);
    expect(isMaximized).toHaveBeenCalledTimes(2);
  });

  it('takes you to the landing from the logo: no thread open, the board closed, a draft set aside', async () => {
    render(TitleBar);
    draftStore.open('/repo');
    draftStore.setText('half a message');
    store.activeSessionId = 'a';
    boardStore.open = true;

    await fireEvent.click(screen.getByRole('button', { name: 'Grove Bench: pick a thread' }));

    expect(store.activeSessionId).toBeNull();
    expect(boardStore.open).toBe(false);
    // Kept, not lost, but the landing shows instead of it.
    expect(draftStore.draft?.text).toBe('half a message');
    expect(draftStore.visible).toBe(false);
    draftStore.show();
    expect(draftStore.visible).toBe(true);
    draftStore.discard();
  });
});

describe('Help', () => {
  // Help loads on first open. Load it here once, since transforming it cold
  // takes several seconds, longer than a test waits for the dialog.
  beforeAll(async () => { await import('./HelpPanel.svelte'); }, 30_000);

  it('opens with F1 from anywhere', async () => {
    render(TitleBar);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'F1' });
    expect(helpStore.open).toBe(true);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('opens with F1 even when a focused element (the terminal) stops the key', async () => {
    render(TitleBar);
    const input = document.createElement('textarea');
    input.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.appendChild(input);
    await fireEvent.keyDown(input, { key: 'F1' });
    expect(helpStore.open).toBe(true);
    input.remove();
  });

  it('ignores F1 with a modifier', async () => {
    render(TitleBar);
    await fireEvent.keyDown(window, { key: 'F1', ctrlKey: true });
    expect(helpStore.open).toBe(false);
  });

  it('opens from the ? button, which names its shortcut', async () => {
    render(TitleBar);
    const button = screen.getByRole('button', { name: 'Help' });
    expect(button).toHaveAttribute('title', 'Help (F1)');
    await fireEvent.click(button);
    expect(helpStore.open).toBe(true);
  });

  it('opens at Getting Started from the first steps', async () => {
    store.repos = [];
    render(FirstSteps);
    await fireEvent.click(screen.getByRole('button', { name: 'New here? Read Getting Started (F1)' }));
    expect(helpStore.open).toBe(true);
    expect(helpStore.topicId).toBe('getting-started');
  });

  it("shows the open thread's name only while the sidebar is collapsed", async () => {
    store.sessions = [{ id: 'a', branch: 'feat-a', repoPath: '/repo', status: 'running', displayName: 'Fix the login' }];
    store.activeSessionId = 'a';
    render(TitleBar);
    expect(screen.queryByTestId('title-thread')).toBeNull();

    panelStore.toggle('sidebar');
    expect(await screen.findByTestId('title-thread')).toHaveTextContent('Fix the login');
    boardStore.open = true;
    await waitFor(() => expect(screen.queryByTestId('title-thread')).toBeNull());
  });
});
