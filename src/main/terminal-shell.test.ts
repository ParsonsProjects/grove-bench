import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = vi.hoisted(() => new Set<string>());
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const lstat = async (file: string) => {
    if (!files.has(file)) throw new Error('ENOENT');
    return { isDirectory: () => false };
  };
  return { ...real, promises: { ...real.promises, lstat } };
});

import { findShell, foundShells, shellToStart } from './terminal-shell.js';

const ENV = {
  SystemRoot: 'C:\\Windows',
  COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
  ProgramFiles: 'C:\\Program Files',
  LOCALAPPDATA: 'C:\\Users\\jo\\AppData\\Local',
  PATH: 'C:\\Windows\\System32',
};
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';

describe('terminal shells', () => {
  beforeEach(() => {
    files.clear();
    files.add('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });

  it('starts Command Prompt from COMSPEC, as Windows does', async () => {
    expect(await shellToStart('cmd', ENV, 'win32')).toEqual({ program: { file: ENV.COMSPEC, args: [] } });
    expect(await shellToStart('cmd', {}, 'win32')).toEqual({ program: { file: 'cmd.exe', args: [] } });
  });

  it('lists only the shells on this PC', async () => {
    expect(await foundShells(ENV, 'win32')).toEqual(['cmd', 'powershell']);
    files.add(GIT_BASH);
    files.add('C:\\Windows\\System32\\wsl.exe');
    expect(await foundShells(ENV, 'win32')).toEqual(['cmd', 'powershell', 'git-bash', 'wsl']);
  });

  it('finds PowerShell 7 on PATH first, then from its installer or the Store', async () => {
    const store = 'C:\\Users\\jo\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
    files.add(store);
    expect((await findShell('pwsh', ENV))?.file).toBe(store);
    files.add('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
    expect((await findShell('pwsh', ENV))?.file).toBe('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
    files.add('D:\\tools\\ps\\pwsh.exe');
    expect((await findShell('pwsh', { ...ENV, PATH: 'C:\\Windows;"D:\\tools\\ps"' }))?.file).toBe('D:\\tools\\ps\\pwsh.exe');
  });

  it.each([
    ['its cmd folder', 'D:\\Git\\cmd', 'D:\\Git\\bin\\bash.exe'],
    ['its mingw64 folder', 'D:\\Git\\mingw64\\bin', 'D:\\Git\\bin\\bash.exe'],
    ['a Scoop shim', 'C:\\Users\\jo\\scoop\\shims', 'C:\\Users\\jo\\scoop\\apps\\git\\current\\bin\\bash.exe'],
  ])('finds Git Bash beside the git on PATH: %s', async (_name, dir, bash) => {
    files.add(GIT_BASH);
    files.add(`${dir}\\git.exe`);
    files.add(bash);
    expect(await findShell('git-bash', { ...ENV, PATH: dir })).toEqual({
      file: bash, args: ['--login', '-i'], env: { CHERE_INVOKING: '1' },
    });
  });

  it("doesn't take WSL's bash.exe for Git Bash", async () => {
    files.add('C:\\Windows\\System32\\bash.exe');
    expect(await findShell('git-bash', ENV)).toBeNull();
  });

  it('never looks in a relative PATH folder, which would be the current one', async () => {
    files.add('bin\\pwsh.exe');
    files.add('pwsh.exe');
    expect(await findShell('pwsh', { PATH: '.;bin;;' })).toBeNull();
  });

  it('gives Command Prompt for a picked shell that is gone, and says so', async () => {
    expect(await shellToStart('git-bash', ENV, 'win32')).toEqual({
      program: { file: ENV.COMSPEC, args: [] }, missingShell: 'git-bash',
    });
  });

  it('starts the login shell outside Windows', async () => {
    expect(await shellToStart('pwsh', { SHELL: '/bin/zsh' }, 'linux')).toEqual({ program: { file: '/bin/zsh', args: [] } });
    expect(await foundShells(ENV, 'linux')).toEqual([]);
  });
});
