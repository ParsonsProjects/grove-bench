import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/svelte';
import { mockGroveBench } from '../../__mocks__/setup.js';
import { settingsStore } from '../../stores/settings.svelte.js';
import GeneralSettings from './GeneralSettings.svelte';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= vi.fn();

async function shellsOffered(): Promise<(string | undefined)[]> {
  const trigger = screen.getByRole('combobox', { name: 'Terminal shell' });
  trigger.focus();
  await fireEvent.keyDown(trigger, { key: 'Enter' });
  return (await screen.findAllByRole('option')).map((o) => o.textContent?.trim());
}

describe('Terminal shell', () => {
  afterEach(() => {
    cleanup();
    settingsStore.draft.terminalShell = 'cmd';
    mockGroveBench.terminalShells.mockResolvedValue([]);
  });

  it('offers the shells on this PC, and warns about git in WSL', async () => {
    mockGroveBench.terminalShells.mockResolvedValue(['cmd', 'powershell', 'wsl']);
    render(GeneralSettings);
    await vi.waitFor(() => expect(mockGroveBench.terminalShells).toHaveBeenCalled());
    expect(await shellsOffered()).toEqual(['Command Prompt', 'Windows PowerShell', 'WSL']);
    expect(screen.queryByText(/use git\.exe there/)).not.toBeInTheDocument();

    settingsStore.draft.terminalShell = 'wsl';
    expect(await screen.findByText(/use git\.exe there/)).toBeInTheDocument();
  });

  it('still shows a picked shell that is gone', async () => {
    settingsStore.draft.terminalShell = 'pwsh';
    mockGroveBench.terminalShells.mockRejectedValue(new Error('no'));
    render(GeneralSettings);
    expect(screen.getByRole('combobox', { name: 'Terminal shell' })).toHaveTextContent('PowerShell 7');
    expect(await shellsOffered()).toEqual(['Command Prompt', 'PowerShell 7']);
  });
});
