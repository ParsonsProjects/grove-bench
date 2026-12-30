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

const reg = vi.hoisted(() => ({ distribution: true }));
vi.mock('./process-host.js', () => ({ runProcess: vi.fn(async () => ({ exitCode: reg.distribution ? 0 : 1 })) }));

import { findShell, foundShells, shellToStart } from './terminal-shell.js';

const ENV = {
  SystemRoot: 'C:\\Windows',
  COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
  ProgramFiles: 'C:\\Program Files',
  LOCALAPPDATA: 'C:\\Users\\jo\\AppData\\Local',
  PATH: 'C:\\Windows\\System32',
};
/** Git for Windows installed in `folder`. */
function addGit(folder: string, tools = 'mingw64') {
  files.add(`${folder}\\git-bash.exe`);
  files.add(`${folder}\\usr\\bin\\bash.exe`);
  files.add(`${folder}\\${tools}\\bin\\git.exe`);
}

describe('terminal shells', () => {
  beforeEach(() => {
    files.clear();
    reg.distribution = true;
    files.add('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });

  it('starts Command Prompt from COMSPEC, as Windows does', async () => {
    expect(await shellToStart('cmd', ENV, 'win32')).toEqual({ program: { file: ENV.COMSPEC, args: [] } });
    expect(await shellToStart('cmd', {}, 'win32')).toEqual({ program: { file: 'cmd.exe', args: [] } });
  });

  it('lists only the shells on this PC', async () => {
    expect(await foundShells(ENV, 'win32')).toEqual(['cmd', 'powershell']);
    addGit('C:\\Program Files\\Git');
    files.add('C:\\Windows\\System32\\wsl.exe');
    expect(await foundShells(ENV, 'win32')).toEqual(['cmd', 'powershell', 'git-bash', 'wsl']);
  });

  it("doesn't offer WSL until it has a Linux distribution, only its installer", async () => {
    files.add('C:\\Windows\\System32\\wsl.exe');
    reg.distribution = false;
    expect(await foundShells(ENV, 'win32')).not.toContain('wsl');
    expect(await shellToStart('wsl', ENV, 'win32')).toMatchObject({ program: { file: ENV.COMSPEC }, missingShell: 'wsl' });
  });

  it("starts WSL's own program over the one in System32 that starts it", async () => {
    files.add('C:\\Windows\\System32\\wsl.exe');
    files.add('C:\\Program Files\\WSL\\wsl.exe');
    expect((await findShell('wsl', ENV))?.file).toBe('C:\\Program Files\\WSL\\wsl.exe');
  });

  it('finds PowerShell 7 from its installer or the Store, else on PATH', async () => {
    const onPath = { ...ENV, PATH: 'C:\\Windows;"D:\\tools\\ps"' };
    files.add('D:\\tools\\ps\\pwsh.exe');
    expect((await findShell('pwsh', onPath))?.file).toBe('D:\\tools\\ps\\pwsh.exe');
    const store = 'C:\\Users\\jo\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
    files.add(store);
    expect((await findShell('pwsh', onPath))?.file).toBe(store);
    files.add('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
    expect((await findShell('pwsh', onPath))?.file).toBe('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
  });

  it.each([
    ['its cmd folder', 'D:\\Git\\cmd', 'D:\\Git'],
    ['its mingw64 folder', 'D:\\Git\\mingw64\\bin', 'D:\\Git'],
    ['a Scoop shim', 'C:\\Users\\jo\\scoop\\shims', 'C:\\Users\\jo\\scoop\\apps\\git\\current'],
  ])('finds Git Bash by the git on PATH, and starts bash itself: %s', async (_name, dir, folder) => {
    addGit(folder);
    files.add(`${dir}\\git.exe`);
    expect(await findShell('git-bash', { ...ENV, PATH: dir })).toEqual({
      file: `${folder}\\usr\\bin\\bash.exe`, args: ['--login', '-i'], env: { MSYSTEM: 'MINGW64', CHERE_INVOKING: '1' },
    });
  });

  it("uses Git's Arm tools where it has those", async () => {
    addGit('C:\\Program Files\\Git', 'clangarm64');
    expect((await findShell('git-bash', ENV))?.env?.MSYSTEM).toBe('CLANGARM64');
  });

  it("doesn't take WSL's or MSYS2's bash.exe for Git Bash", async () => {
    files.add('C:\\Windows\\System32\\bash.exe');
    files.add('C:\\msys64\\usr\\bin\\git.exe');
    files.add('C:\\msys64\\usr\\bin\\bash.exe');
    expect(await findShell('git-bash', { ...ENV, PATH: 'C:\\Windows\\System32;C:\\msys64\\usr\\bin' })).toBeNull();
  });

  it("never looks in PATH's relative folders, or network ones, which can hang", async () => {
    files.add('bin\\pwsh.exe');
    files.add('pwsh.exe');
    files.add('\\\\server\\tools\\pwsh.exe');
    expect(await findShell('pwsh', { PATH: '.;bin;;\\\\server\\tools' })).toBeNull();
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
