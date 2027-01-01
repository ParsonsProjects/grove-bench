import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/svelte';
import { mockGroveBench } from '../../__mocks__/setup.js';
import { settingsStore } from '../../stores/settings.svelte.js';
import GitSettings from './GitSettings.svelte';

/** Settings with keepBaseCurrent saved as `on`. */
function open(on: boolean): void {
  settingsStore.current = { ...settingsStore.current, keepBaseCurrent: on };
  settingsStore.draft = { ...settingsStore.draft, keepBaseCurrent: on };
  render(GitSettings);
}

describe('Keep base branches up to date', () => {
  beforeEach(() => mockGroveBench.baseUpdates.mockReset().mockResolvedValue(null));
  afterEach(() => { cleanup(); settingsStore.current = { ...settingsStore.current, keepBaseCurrent: false }; });

  it('says nothing and asks nothing while it is off', () => {
    open(false);
    expect(screen.queryByTestId('base-updates')).toBeNull();
    expect(mockGroveBench.baseUpdates).not.toHaveBeenCalled();
  });

  it('says it is checking until the first round has ended', () => {
    open(true);
    expect(screen.getByTestId('base-updates')).toHaveTextContent('Checking your projects…');
  });

  it('names the projects it could not bring up to date, with why', async () => {
    mockGroveBench.baseUpdates.mockResolvedValue({ at: Date.now(), behind: [{ repoPath: 'C:\\code\\web', why: 'main is checked out in another worktree' }] });
    open(true);
    expect(await screen.findByText(/Not brought up to date/)).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('web: main is checked out in another worktree');
  });

  it('says so when there is nothing left to do', async () => {
    mockGroveBench.baseUpdates.mockResolvedValue({ at: Date.now(), behind: [] });
    open(true);
    expect(await screen.findByText(/Nothing left to bring up to date/)).toBeInTheDocument();
  });
});
