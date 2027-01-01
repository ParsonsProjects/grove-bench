import { describe, it, expect } from 'vitest';
import { commandFor, installedCommand, needsNode, npmCommand, powershellCommand } from './shell-command.js';
import { TERMINAL_SHELLS } from './types.js';

describe('commandFor', () => {
  it('gives a plain command as it is, and runs it on Windows from WSL', () => {
    const install = 'npm install -g opencode-ai';
    expect(TERMINAL_SHELLS.map((s) => commandFor(install, s))).toEqual([install, install, install, install, `cmd.exe /c ${install}`]);
    expect(commandFor('git config --global user.name "Your Name"', 'wsl')).toBe('git.exe config --global user.name "Your Name"');
  });

  it("gives each shell its own line, PowerShell 7 taking Windows PowerShell's", () => {
    const lines = { cmd: 'c', powershell: 'p', 'git-bash': 'b', wsl: 'w' };
    expect(TERMINAL_SHELLS.map((s) => commandFor(lines, s))).toEqual(['c', 'p', 'p', 'b', 'w']);
  });
});

describe('npmCommand', () => {
  it("keeps clear of npm's PowerShell script, which a new PC won't run", () => {
    const line = npmCommand('install -g x');
    expect(line).toEqual({ cmd: 'npm install -g x', powershell: 'npm.cmd install -g x', 'git-bash': 'npm install -g x', wsl: 'cmd.exe /c npm install -g x' });
    expect(installedCommand('copilot login')).toMatchObject({ cmd: 'copilot login', powershell: 'cmd /c copilot login' });
    expect([line, 'npx y', 'uv tool install z', installedCommand('gemini')].map(needsNode)).toEqual([true, true, false, false]);
  });
});

describe('powershellCommand', () => {
  it('runs a PowerShell line from every shell, or the installer\'s own in Command Prompt', () => {
    const run = 'powershell.exe -NoProfile -Command "irm https://x.dev/i.ps1 | iex"';
    expect(powershellCommand('irm https://x.dev/i.ps1 | iex')).toEqual({ cmd: run, powershell: 'irm https://x.dev/i.ps1 | iex', 'git-bash': run, wsl: run });
    expect(powershellCommand('irm https://x.dev/i.ps1 | iex', 'i.cmd')).toMatchObject({ cmd: 'i.cmd', wsl: run });
  });
});
