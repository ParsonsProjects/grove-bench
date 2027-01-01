import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const run = vi.hoisted(() => vi.fn());
vi.mock('./process-host-run.js', () => ({ runInAgentHost: run }));
vi.mock('./logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));

import { refreshWindowsPath, savedPathIn, withSavedPath } from './windows-path.js';

describe('withSavedPath', () => {
  it('adds the folders PATH does not have, after its own, whatever their case or last slash', () => {
    const saved = 'C:\\Windows\\;c:\\tools\r\nC:\\Users\\José\\AppData\\Local\\agy\\bin;"C:\\Windows"\r\n';
    expect(withSavedPath('C:\\Tools;C:\\Windows;', saved)).toBe('C:\\Tools;C:\\Windows;C:\\Users\\José\\AppData\\Local\\agy\\bin');
  });

  it('leaves PATH as it is when there is nothing new', () => {
    expect(withSavedPath('C:\\Tools;;C:\\Windows;', 'C:\\tools\r\n\r\n')).toBe('C:\\Tools;;C:\\Windows;');
  });
});

/** What reg.exe prints for a PATH saved as `type`. */
const printed = (type: string, value: string, name = 'Path') => `\r\nHKEY_CURRENT_USER\\Environment\r\n    ${name}    ${type}    ${value}\r\n\r\n`;

describe('savedPathIn', () => {
  it("reads the computer's folders, then the user's, with their variables filled in whatever their case", () => {
    const both = printed('REG_EXPAND_SZ', '%SystemRoot%\\system32;%systemroot%;C:\\Program Files\\Git\\cmd') + printed('REG_EXPAND_SZ', '%USERPROFILE%\\AppData\\Local\\agy\\bin;', 'PATH');
    expect(savedPathIn(both, { SYSTEMROOT: 'C:\\Windows', UserProfile: 'C:\\Users\\José' }))
      .toBe('C:\\Windows\\system32;C:\\Windows;C:\\Program Files\\Git\\cmd;C:\\Users\\José\\AppData\\Local\\agy\\bin');
  });

  it('leaves the percent signs in a value Windows fills nothing in', () => {
    expect(savedPathIn(printed('REG_SZ', 'C:\\100%\\a;C:\\%TEMP%\\b'), { TEMP: 'C:\\t' })).toBe('C:\\100%\\a;C:\\%TEMP%\\b');
  });

  it('leaves out a folder that came back garbled, or with a variable it does not have', () => {
    const lost = Buffer.from('C:\\Users\\Jos\u0082\\bin', 'latin1').toString('utf8');
    expect(savedPathIn(printed('REG_EXPAND_SZ', `${lost};C:\\Users\\?ukasz\\bin;%NOT_SET%\\bin;C:\\good`), {})).toBe('C:\\good');
  });

  it('finds nothing where there is no saved PATH', () => {
    expect(savedPathIn('\r\n', {})).toBe('');
  });
});

describe('refreshWindowsPath', () => {
  const platform = process.platform;
  const saved = process.env.PATH;
  beforeEach(() => {
    run.mockReset();
    Object.defineProperty(process, 'platform', { value: 'win32' });
    process.env.PATH = 'C:\\Windows';
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    process.env.PATH = saved;
  });

  it('takes new folders into the PATH programs are started with, in one read for agents checked together', async () => {
    run.mockResolvedValue({ stdout: printed('REG_SZ', 'C:\\Windows;C:\\new') });
    expect(await Promise.all([refreshWindowsPath(), refreshWindowsPath()])).toEqual([true, true]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(process.env.PATH).toBe('C:\\Windows;C:\\new');
    expect(await refreshWindowsPath()).toBe(false);
  });

  it('reads it with reg.exe from System32, once the console writes UTF-8', async () => {
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    run.mockResolvedValue({ stdout: '' });
    await refreshWindowsPath();
    vi.unstubAllEnvs();
    const [file, args, options] = run.mock.calls[0] as [string, string[], object];
    expect([file, ...args].join(' ')).toBe(
      '"C:\\Windows\\System32\\chcp.com" 65001 >nul && '
      + '("C:\\Windows\\System32\\reg.exe" query "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment" /v Path'
      + ' & "C:\\Windows\\System32\\reg.exe" query "HKCU\\Environment" /v Path & exit 0)',
    );
    expect(options).toMatchObject({ shell: true, timeout: 10_000 });
  });

  it('leaves PATH alone when it cannot be read, or off Windows', async () => {
    run.mockRejectedValue(new Error('timed out'));
    expect(await refreshWindowsPath()).toBe(false);
    expect(process.env.PATH).toBe('C:\\Windows');
    run.mockClear();
    Object.defineProperty(process, 'platform', { value: 'linux' });
    expect(await refreshWindowsPath()).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

// AVG and Avast take a hidden PowerShell started by the app for malware, and
// quarantine the app (process-tree-kill.ts). It came back once.
describe('PowerShell', () => {
  /** Files that name it without starting it themselves. */
  const NAMES_IT: Record<string, string[]> = {
    // The user's own choice of shell for the Terminal tab.
    'terminal-shell.ts': ['PowerShell', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'],
    // Shells whose launches the log names by the command they run.
    'freeze-log.ts': ['powershell.exe', 'pwsh.exe'],
    // The syntax an agent's own command is read as.
    'agent-utils.ts': ['./powershell-aliases.js', 'powershell'],
    'powershell-aliases.ts': ['powershell_ise.exe'],
    'adapters/claude-code.ts': ['PowerShell', 'powershell'],
    'adapters/acp/acp-adapter.ts': ['powershell'],
  };

  it('is never started by the main process', () => {
    const files = (fs.readdirSync(import.meta.dirname, { recursive: true }) as string[]).map((f) => f.split(path.sep).join('/'));
    const found: string[] = [];
    for (const file of files) {
      if (!/\.[cm]?ts$/.test(file) || /\.test\.ts$/.test(file) || file.includes('__mocks__/')) continue;
      const text = fs.readFileSync(path.join(import.meta.dirname, file), 'utf8');
      if (!/powershell|pwsh/i.test(text)) continue;
      const visit = (node: ts.Node) => {
        const written = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text : '';
        if (/\b(powershell|pwsh)/i.test(written) && !NAMES_IT[file]?.includes(written)) found.push(`${file}: ${written}`);
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
    }
    expect(found).toEqual([]);
  });
});
