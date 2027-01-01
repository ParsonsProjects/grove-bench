import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import CommandLine from './CommandLine.svelte';
import { commandShell } from '../stores/command-shell.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import type { ShellCommand } from '../../shared/shell-command.js';
import type { TerminalShell } from '../../shared/types.js';

const LINES: ShellCommand = { cmd: 'for cmd', powershell: 'for ps', 'git-bash': 'for bash', wsl: 'for wsl' };

describe('CommandLine', () => {
  function show(command: ShellCommand, terminalShell: TerminalShell, found: TerminalShell[]) {
    mockGroveBench.terminalShells.mockResolvedValue(found);
    settingsStore.current = { ...settingsStore.current, terminalShell };
    render(CommandLine, { command, label: 'Install command' });
  }
  const shown = () => screen.getByRole('group', { name: 'Install command' }).textContent?.trim();

  // It is kept for as long as the app runs.
  beforeEach(() => commandShell.pick(null));
  afterEach(() => {
    settingsStore.current = { ...settingsStore.current, terminalShell: 'cmd' };
    mockGroveBench.terminalShells.mockResolvedValue([]);
  });

  it("starts with the Terminal shell setting's line and offers the shells on this PC", async () => {
    show(LINES, 'pwsh', ['cmd', 'powershell', 'pwsh', 'git-bash']);
    await vi.waitFor(() => expect(shown()).toBe('for ps'));
    expect(screen.getAllByRole('radio').map((r) => r.textContent?.trim())).toEqual(['Command Prompt', 'PowerShell', 'Git Bash']);
    expect(screen.getByRole('radio', { name: 'PowerShell' }).getAttribute('aria-checked')).toBe('true');
  });

  it('changes the line with the shell picked', async () => {
    show(LINES, 'cmd', ['cmd', 'powershell', 'wsl']);
    const wsl = await screen.findByRole('radio', { name: 'WSL' });
    expect(shown()).toBe('for cmd');
    wsl.click();
    await vi.waitFor(() => expect(shown()).toBe('for wsl'));
  });

  it("uses Command Prompt's line when the setting's shell isn't on this PC", async () => {
    show(LINES, 'git-bash', ['cmd', 'powershell']);
    await screen.findByRole('radio', { name: 'PowerShell' });
    expect(shown()).toBe('for cmd');
  });

  it('says an npm command needs Node.js, and where to get it', async () => {
    show('npm install -g x', 'cmd', ['cmd']);
    (await screen.findByRole('button', { name: 'Get Node.js' })).click();
    expect(mockGroveBench.openExternal).toHaveBeenCalledWith('https://nodejs.org/en/download');
  });

  it('offers no shells for a command they all take', async () => {
    show('npm install -g x', 'powershell', ['cmd', 'powershell']);
    await vi.waitFor(() => expect(commandShell.current).toBe('powershell'));
    expect(shown()).toBe('npm install -g x');
    expect(screen.queryByRole('radio')).toBeNull();
  });
});
