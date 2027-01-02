import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The CLI lookup runs in the process host (runProcess) and the claude CLI
// in the agent host (runInAgentHost), never here.
const runMock = vi.hoisted(() => vi.fn());
vi.mock('../process-host.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runProcess: runMock,
}));
const agentRunMock = vi.hoisted(() => vi.fn());
vi.mock('../process-host-run.js', () => ({ runInAgentHost: agentRunMock }));
const childProcess = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn() }));
vi.mock('node:child_process', () => childProcess);

vi.mock('../credentials.js', () => ({
  getApiKey: vi.fn(() => null),
}));

vi.mock('../logger.js', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { ClaudeCodeAdapter, CLAUDE_AUTH_ERROR_MESSAGE, envAuthMethod, pickCliPath, transformMessage, verifyAnthropicKey } from './claude-code.js';
import { getApiKey } from '../credentials.js';
import { logger } from '../logger.js';
import { net } from 'electron';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { commandFor } from '../../shared/shell-command.js';

type ExecResult = { stdout: string } | Error;

/** Answer each CLI call in order, wherever it runs: `which claude`, then
 *  `claude auth status`. */
function cliAnswers(...answers: ExecResult[]): void {
  const answer = async () => {
    const next = answers.shift() ?? new Error('unexpected CLI call');
    if (next instanceof Error) throw next;
    return { stdout: next.stdout, stderr: '', exitCode: 0, failed: false, timedOut: false };
  };
  runMock.mockImplementation(answer);
  agentRunMock.mockImplementation(answer);
}

const AUTH_ENV = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD'];
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  vi.clearAllMocks();
  savedEnv = Object.fromEntries(AUTH_ENV.map((k) => [k, process.env[k]]));
  for (const k of AUTH_ENV) delete process.env[k];
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('envAuthMethod()', () => {
  it('returns null with no credentials in the environment', () => {
    expect(envAuthMethod({})).toBeNull();
    expect(envAuthMethod({ ANTHROPIC_API_KEY: '  ' })).toBeNull();
  });

  it('recognises an API key', () => {
    expect(envAuthMethod({ ANTHROPIC_API_KEY: 'sk-test' })).toBe('ANTHROPIC_API_KEY');
  });

  it('recognises third-party provider switches', () => {
    expect(envAuthMethod({ CLAUDE_CODE_USE_BEDROCK: '1' })).toBe('Amazon Bedrock');
    expect(envAuthMethod({ CLAUDE_CODE_USE_VERTEX: 'true' })).toBe('Google Vertex AI');
    expect(envAuthMethod({ CLAUDE_CODE_USE_FOUNDRY: '1' })).toBe('Microsoft Foundry');
    expect(envAuthMethod({ CLAUDE_CODE_USE_ANTHROPIC_AWS: '1' })).toBe('Claude Platform on AWS');
    expect(envAuthMethod({ CLAUDE_CODE_USE_MANTLE: '1' })).toBe('Amazon Bedrock (Mantle)');
    expect(envAuthMethod({ CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '1' })).toBe('Claude Platform on Google Cloud');
  });

  it('ignores switches that are turned off', () => {
    expect(envAuthMethod({ CLAUDE_CODE_USE_BEDROCK: '0' })).toBeNull();
    expect(envAuthMethod({ CLAUDE_CODE_USE_VERTEX: '' })).toBeNull();
  });
});

describe('ClaudeCodeAdapter.checkPrerequisites()', () => {
  const adapter = new ClaudeCodeAdapter();

  it('reports the CLI missing and no credentials', async () => {
    cliAnswers(new Error('not found'));
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: false, authenticated: false });
  });

  it('counts an env API key as signed in even without the CLI', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    cliAnswers(new Error('not found'));
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: false, authenticated: true, authMethod: 'ANTHROPIC_API_KEY' });
  });

  it('skips the CLI auth probe when the environment already has credentials', async () => {
    process.env.CLAUDE_CODE_USE_BEDROCK = '1';
    cliAnswers({ stdout: '/usr/bin/claude\n' });
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: true, path: '/usr/bin/claude', authenticated: true, authMethod: 'Amazon Bedrock' });
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(agentRunMock).not.toHaveBeenCalled();
  });

  it('reads the CLI sign-in', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, { stdout: '{"loggedIn":true,"authMethod":"claude.ai","email":"a@b.c"}' });
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: true, authenticated: true, authMethod: 'claude.ai', email: 'a@b.c' });
  });

  it('reads a sign-out, which the CLI reports with exit code 1', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, Object.assign(new Error('Command failed'), { code: 1, stdout: '{"loggedIn":false}\n' }));
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: true, authenticated: false });
    expect(status.authUnchecked).toBeUndefined();
  });

  it('finds the sign-in when the CLI prints a notice around it', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, { stdout: 'Update available.\n{"loggedIn":true,"authMethod":"claude.ai"}\n' });
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: true, authenticated: true, authMethod: 'claude.ai' });
  });

  it('skips braces in text around the sign-in', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, { stdout: 'Warning: config {x} ignored\n{"loggedIn":false}\n' });
    expect(await adapter.checkPrerequisites()).toMatchObject({ authenticated: false });
    cliAnswers({ stdout: '/usr/bin/claude\n' }, { stdout: '{"loggedIn":true}\nSee {docs}\n' });
    expect(await adapter.checkPrerequisites()).toMatchObject({ authenticated: true });
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();
  });

  it('quotes a CLI path with a space, which cmd.exe would cut short', async () => {
    cliAnswers({ stdout: '/opt/my tools/claude\n' }, { stdout: '{"loggedIn":true}' });
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ path: '/opt/my tools/claude', authenticated: true });
    expect(agentRunMock.mock.calls[0][0]).toBe('"/opt/my tools/claude"');
  });

  it('treats a failed run with no JSON (an older CLI without --json) as unchecked', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, Object.assign(new Error("Command failed: claude auth status --json\nerror: unknown option '--json'"), { code: 1, stdout: '' }));
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: true, authenticated: true, authUnchecked: true });
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringMatching(/unknown option '--json'.*code 1/s));
  });

  it('leaves email addresses out of the log', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, { stdout: 'Signed in as me@corp.example (token expired)\n' });
    await adapter.checkPrerequisites();
    const logged = String(vi.mocked(logger.warn).mock.calls[0]?.[0]);
    expect(logged).toContain('Signed in as <email>');
    expect(logged).not.toContain('me@corp.example');
  });

  it('keeps package paths in the log', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, Object.assign(new Error('Command failed\nCannot find C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js'), { code: 1, stdout: '' }));
    await adapter.checkPrerequisites();
    expect(String(vi.mocked(logger.warn).mock.calls[0]?.[0])).toContain('node_modules\\@anthropic-ai\\claude-code\\cli.js');
  });

  it("doesn't lock anyone out when the check itself fails, and logs why", async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, Object.assign(new Error('Command failed: claude auth status --json'), { killed: true, signal: 'SIGTERM', code: null }));
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: true, authenticated: true, authUnchecked: true });
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringMatching(/auth status.*timed out.*signal SIGTERM/));
  });

  it('treats output without a sign-in as unchecked, not signed out', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, { stdout: 'Something went wrong\n' });
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: true, authenticated: true, authUnchecked: true });
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining('Something went wrong'));
  });

  it('puts a time limit on both CLI calls', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, { stdout: '{"loggedIn":false}' });
    await adapter.checkPrerequisites();
    const calls = [...runMock.mock.calls, ...agentRunMock.mock.calls];
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect((call[2] as { timeout?: number }).timeout).toBeGreaterThan(0);
    }
  });

  it('looks the CLI up in the process host and asks it for the sign-in in the agent host, both safe to run again', async () => {
    cliAnswers({ stdout: '/usr/bin/claude\n' }, { stdout: '{"loggedIn":true}' });
    await adapter.checkPrerequisites();
    const lookup = process.platform === 'win32' ? 'where.exe' : 'which';
    // The lookup needs no shell; `auth status` runs as the CLI always has,
    // its command line in a shell.
    expect(runMock.mock.calls).toEqual([[lookup, ['claude'], { cwd: path.dirname(process.execPath), timeout: 10_000, idempotent: true }]]);
    expect(agentRunMock.mock.calls).toEqual([
      ['/usr/bin/claude', ['auth', 'status', '--json'], { timeout: 15_000, idempotent: true, shell: true }],
    ]);
    expect(childProcess.execFile).not.toHaveBeenCalled();
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });
});

describe('ClaudeCodeAdapter MCP and plugin commands', () => {
  const adapter = new ClaudeCodeAdapter();
  const ran = () => agentRunMock.mock.calls.map(([file, args, opts]) => [file, args, opts]);

  beforeEach(() => {
    agentRunMock.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0, failed: false, timedOut: false });
  });

  afterEach(() => {
    // Nothing here starts a process in the main process, or in the process host.
    expect(childProcess.execFile).not.toHaveBeenCalled();
    expect(childProcess.spawn).not.toHaveBeenCalled();
    expect(runMock).not.toHaveBeenCalled();
  });

  it('lists MCP servers through the CLI in the agent host, in a shell, safe to run again', async () => {
    agentRunMock.mockResolvedValueOnce({ stdout: 'figma: https://mcp.figma.com/mcp (HTTP) - ✔ Connected\n', stderr: '', exitCode: 0, failed: false, timedOut: false });
    expect(await adapter.listConfiguredMcpServers('/repo')).toEqual([expect.objectContaining({ name: 'figma' })]);
    expect(ran()).toEqual([['claude', ['mcp', 'list'], { shell: true, cwd: '/repo', timeout: 60_000, idempotent: true }]]);
    // The user's own, not from Grove's working folder: a project's servers would start.
    agentRunMock.mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0, failed: false, timedOut: false });
    await adapter.listConfiguredMcpServers();
    expect(ran()[1][2]).toMatchObject({ cwd: os.homedir() });
  });

  it("says so when the CLI isn't there", async () => {
    agentRunMock.mockRejectedValueOnce(Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
    await expect(adapter.listConfiguredMcpServers('/repo')).rejects.toThrow("The claude command wasn't found");
  });

  it('adds and removes MCP servers through the CLI in the agent host, args quoted for the shell', async () => {
    await adapter.addConfiguredMcpServer({ name: 'my-server', transport: 'stdio', scope: 'user', commandOrUrl: 'npx', args: ['some mcp'], cwd: '/repo' });
    await adapter.removeConfiguredMcpServer('my-server', 'user', '/repo');
    expect(ran()).toEqual([
      ['claude', ['mcp', 'add', '-s', 'user', '-t', 'stdio', 'my-server', '--', 'npx', '"some mcp"'], { shell: true, cwd: '/repo', timeout: 30_000 }],
      ['claude', ['mcp', 'remove', '-s', 'user', 'my-server'], { shell: true, cwd: '/repo', timeout: 30_000 }],
    ]);
  });

  describe('when a hung server uses up the time for the check', () => {
    let root: string;
    let configDir: string;
    let repo: string;
    const timedOut = (stdout: string) => Object.assign(new Error('Command timed out after 60000 milliseconds: claude mcp list'), { stdout, stderr: '', timedOut: true });
    const account = () => new ClaudeCodeAdapter(undefined, { id: 'claude-account-work', name: 'Work', configDir });

    beforeEach(() => {
      root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-mcp-list-')));
      configDir = path.join(root, 'config');
      repo = path.join(root, 'repo');
      fs.mkdirSync(configDir);
      fs.mkdirSync(repo);
    });

    afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

    it('lists what was printed, and the other servers set up there as not checked', async () => {
      fs.writeFileSync(path.join(configDir, '.claude.json'), JSON.stringify({
        mcpServers: { good: { command: 'node', args: ['x'] }, hung: { type: 'stdio', command: 'npx', args: ['hung', '--api-key', 'k1'] } },
        projects: {
          // As Claude Code writes a folder on Windows.
          [repo.replaceAll('\\', '/')]: { mcpServers: { mine: { type: 'sse', url: 'https://a.example/sse' } } },
          [path.join(root, 'other')]: { mcpServers: { elsewhere: { command: 'x' } } },
        },
      }));
      fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { team: { type: 'http', url: 'https://t.example/mcp' } } }));
      agentRunMock.mockRejectedValueOnce(timedOut('Checking MCP server health…\n\ngood: node x - ✔ Connected'));
      const unchecked = { status: 'not-checked', statusHint: expect.stringMatching(/ran out of time/) };
      const listed = await account().listConfiguredMcpServers(repo);
      expect(listed).toHaveLength(4);
      expect(listed).toEqual(expect.arrayContaining([
        { name: 'good', target: 'node x', status: 'connected' },
        { name: 'hung', target: 'npx hung --api-key ***', ...unchecked },
        { name: 'mine', target: 'https://a.example/sse', transport: 'SSE', ...unchecked },
        { name: 'team', target: 'https://t.example/mcp', transport: 'HTTP', ...unchecked },
      ]));
    });

    it("lists only the user's own without a project", async () => {
      fs.writeFileSync(path.join(configDir, '.claude.json'), JSON.stringify({
        mcpServers: { hung: { command: 'npx' } },
        projects: { [repo]: { mcpServers: { mine: { command: 'x' } } } },
      }));
      agentRunMock.mockRejectedValueOnce(timedOut(''));
      expect((await account().listConfiguredMcpServers()).map((s) => s.name)).toEqual(['hung']);
    });

    it('still fails when there is nothing to list, and for any other failure', async () => {
      agentRunMock.mockRejectedValueOnce(timedOut(''));
      await expect(account().listConfiguredMcpServers(repo)).rejects.toMatchObject({ timedOut: true });
      fs.writeFileSync(path.join(configDir, '.claude.json'), JSON.stringify({ mcpServers: { good: { command: 'node' } } }));
      agentRunMock.mockRejectedValueOnce(Object.assign(new Error('exit 1'), { stdout: 'good: node - ✔ Connected', exitCode: 1, timedOut: false }));
      await expect(account().listConfiguredMcpServers(repo)).rejects.toThrow('exit 1');
    });
  });

  it("removes a server listed without a project from the user's own folder, where it was listed", async () => {
    await adapter.removeConfiguredMcpServer('my-server');
    expect(ran()).toEqual([['claude', ['mcp', 'remove', 'my-server'], { shell: true, cwd: os.homedir(), timeout: 30_000 }]]);
  });

  it('lists, installs, uninstalls, enables and disables plugins through the CLI in the agent host', async () => {
    agentRunMock.mockResolvedValueOnce({ stdout: '{"installed":[{"id":"p@m"}],"available":[]}', stderr: '', exitCode: 0, failed: false, timedOut: false });
    expect(await adapter.listPlugins()).toEqual({ installed: [{ id: 'p@m' }], available: [] });
    await adapter.installPlugin('p@m', 'project');
    await adapter.uninstallPlugin('p@m', { scope: 'user' });
    await adapter.enablePlugin('p@m', { scope: 'user' });
    await adapter.disablePlugin('p@m', { scope: 'user' });
    expect(ran()).toEqual([
      // Only listing is safe to run again.
      ['claude', ['plugin', 'list', '--json', '--available'], { shell: true, idempotent: true, timeout: 60_000 }],
      ['claude', ['plugin', 'install', 'p@m', '--scope', 'project'], { shell: true }],
      ['claude', ['plugin', 'uninstall', 'p@m', '--scope', 'user'], { shell: true }],
      ['claude', ['plugin', 'enable', 'p@m', '--scope', 'user'], { shell: true }],
      ['claude', ['plugin', 'disable', 'p@m', '--scope', 'user'], { shell: true }],
    ]);
  });

  it("changes a project's plugin from its folder, and says so when that has gone", async () => {
    const here = process.cwd();
    await adapter.uninstallPlugin('p@m', { scope: 'project', projectPath: here });
    expect(ran()).toEqual([['claude', ['plugin', 'uninstall', 'p@m', '--scope', 'project'], { shell: true, cwd: here }]]);
    await expect(adapter.disablePlugin('p@m', { scope: 'local', projectPath: '/gone/app' })).rejects.toThrow("/gone/app, wasn't found");
    expect(ran()).toHaveLength(1);
  });

  describe("whether a project's plugins are on", () => {
    let root: string;
    beforeEach(() => { root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-plugins-'))); });
    afterEach(() => {
      vi.restoreAllMocks();
      agentRunMock.mockReset();
      fs.rmSync(root, { recursive: true, force: true });
    });
    const folder = (name: string) => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir);
      return dir;
    };
    const row = (id: string, enabled: boolean, projectPath?: string) => ({ id, scope: projectPath ? 'project' : 'user', enabled, ...(projectPath ? { projectPath } : {}) });
    /** The list as the CLI gives it: by the folder it runs in. `inFolder` is
     *  the list there. */
    const listsAs = (outside: object[], inFolder: (cwd: string) => Promise<unknown>) => agentRunMock.mockImplementation(async (_file: string, _args: string[], { cwd }: { cwd?: string }) => ({
      stdout: JSON.stringify(cwd ? await inFolder(cwd) : { installed: outside, available: [] }), stderr: '', exitCode: 0, failed: false, timedOut: false,
    }));
    const states = async () => (await adapter.listPlugins()).installed.map((p) => [p.id, p.enabled]);

    it('asks in each project folder once, as Claude Code says off for them anywhere else', async () => {
      const [a, b] = [folder('a'), folder('b')];
      const rows = (cwd?: string) => [row('p@m', cwd === a, a), row('q@m', false, a), row('p@m', cwd === b, b), row('u@m', !cwd)];
      // A list by itself, or beside what can be installed: read both.
      listsAs(rows(), async (cwd) => (cwd === a ? rows(a) : { installed: rows(b) }));
      expect(await states()).toEqual([['p@m', true], ['q@m', false], ['p@m', true], ['u@m', true]]);
      expect(ran().slice(1).map(([, args, opts]) => [args, opts.cwd]).sort((x, y) => (x[1] < y[1] ? -1 : 1)))
        .toEqual([[['plugin', 'list', '--json'], a], [['plugin', 'list', '--json'], b]]);
    });

    it("doesn't say on or off for a folder that has gone or doesn't answer", async () => {
      const [a, slow] = [folder('a'), folder('slow')];
      const gone = path.join(root, 'gone');
      const rows = [row('p@m', false, a), row('p@m', false, slow), row('p@m', false, gone), row('u@m', true)];
      listsAs(rows, async (cwd) => {
        if (cwd === slow) throw Object.assign(new Error('timed out'), { timedOut: true });
        return [row('p@m', true, a)];
      });
      expect(await states()).toEqual([['p@m', true], ['p@m', undefined], ['p@m', undefined], ['u@m', true]]);
      expect(ran().map(([, , opts]) => opts.cwd)).not.toContain(gone);
      for (const [, , opts] of ran().slice(1)) expect(opts.timeout).toBeLessThanOrEqual(10_000);
    });

    it('asks in a few folders at a time, and in no more once the time is up', async () => {
      const dirs = Array.from({ length: 9 }, (_, i) => folder(`p${i}`));
      let now = 1_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      let running = 0;
      let most = 0;
      listsAs(dirs.map((d) => row('p@m', false, d)), async (cwd) => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => { setImmediate(resolve); });
        running--;
        now += 3_000;
        return [row('p@m', true, cwd)];
      });
      const on = (await states()).filter(([, enabled]) => enabled === true).length;
      expect(most).toBeGreaterThan(1);
      expect(most).toBeLessThanOrEqual(4);
      expect(on).toBeGreaterThan(0);
      expect(on).toBeLessThan(9);
    });
  });

  it('gives the scopes of a server set in several, for the user to pick one', async () => {
    agentRunMock.mockRejectedValueOnce(Object.assign(new Error('exit 1'), { stderr: 'MCP server "same" exists in multiple scopes:\n  - Local config\n\nTo remove from a specific scope, use:\n  claude mcp remove same -s local\n  claude mcp remove same -s user\n' }));
    expect(await adapter.removeConfiguredMcpServer('same', undefined, '/repo')).toEqual(['local', 'user']);
  });

  it('passes a failed CLI command on, a plugin list too', async () => {
    agentRunMock.mockRejectedValue(Object.assign(new Error('Command failed with exit code 1: claude plugin install x'), { exitCode: 1, stderr: 'not found' }));
    await expect(adapter.installPlugin('x')).rejects.toMatchObject({ exitCode: 1, stderr: 'not found' });
    await expect(adapter.listPlugins()).rejects.toMatchObject({ stderr: 'not found' });
    agentRunMock.mockResolvedValue({ stdout: 'Update available', stderr: '', exitCode: 0, failed: false, timedOut: false });
    await expect(adapter.listPlugins()).rejects.toThrow("wasn't a list of plugins");
  });
});

describe('pickCliPath()', () => {
  it("prefers a runnable file over npm's extensionless shell script on Windows", () => {
    const where = 'C:\\Users\\me\\AppData\\Roaming\\npm\\claude\r\nC:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd\r\n';
    expect(pickCliPath(where, 'win32')).toBe('C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd');
  });

  it('takes the first line when nothing better is listed, or off Windows', () => {
    expect(pickCliPath('C:\\tools\\claude\r\n', 'win32')).toBe('C:\\tools\\claude');
    expect(pickCliPath('/usr/local/bin/claude\n/usr/bin/claude\n', 'linux')).toBe('/usr/local/bin/claude');
    expect(pickCliPath('\n', 'win32')).toBeUndefined();
  });
});

describe('ClaudeCodeAdapter saved API key', () => {
  const adapter = new ClaudeCodeAdapter();

  it('offers an Anthropic API key', () => {
    expect(adapter.apiKey).toMatchObject({ envVar: 'ANTHROPIC_API_KEY', label: 'Anthropic API key' });
    expect(adapter.apiKey.helpUrl).toMatch(/^https:\/\//);
  });

  it('passes a saved key to the agent as ANTHROPIC_API_KEY', () => {
    vi.mocked(getApiKey).mockReturnValue('sk-saved');
    expect(adapter['savedKeyEnv']()).toEqual({ ANTHROPIC_API_KEY: 'sk-saved' });
    expect(getApiKey).toHaveBeenCalledWith('claude-code');
  });

  it('adds nothing when no key is saved', () => {
    vi.mocked(getApiKey).mockReturnValue(null);
    expect(adapter['savedKeyEnv']()).toEqual({});
  });
});

describe('verifyAnthropicKey()', () => {
  const answer = (status: number) => vi.fn().mockResolvedValue({ ok: status >= 200 && status < 300, status });

  it('accepts a key Anthropic accepts, sending it the way the API expects', async () => {
    const fetchFn = answer(200);
    expect(await verifyAnthropicKey('sk-good', { env: {}, fetchFn })).toBe(true);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/models?limit=1');
    expect(init.headers).toEqual({ 'x-api-key': 'sk-good', 'anthropic-version': '2023-06-01' });
  });

  it('refuses a key Anthropic answers 401 to', async () => {
    expect(await verifyAnthropicKey('typo', { env: {}, fetchFn: answer(401) })).toBe(false);
  });

  it("can't tell on other answers or when offline", async () => {
    expect(await verifyAnthropicKey('k', { env: {}, fetchFn: answer(500) })).toBeNull();
    expect(await verifyAnthropicKey('k', { env: {}, fetchFn: answer(403) })).toBeNull();
    expect(await verifyAnthropicKey('k', { env: {}, fetchFn: vi.fn().mockRejectedValue(new Error('offline')) })).toBeNull();
  });

  it('checks nothing when conversations go to a custom endpoint', async () => {
    const fetchFn = answer(401);
    expect(await verifyAnthropicKey('k', { env: { ANTHROPIC_BASE_URL: 'https://gateway.example' }, fetchFn })).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('a refused sign-in mid-conversation', () => {
  /** An assistant message as the CLI sends it, with only the fields transformMessage reads. */
  const sdk = (message: object) => message as SDKMessage;

  it("replaces the CLI's \"Invalid API key\" reply with Grove's own help, flagged as an auth failure", () => {
    const events = transformMessage(sdk({
      type: 'assistant',
      error: 'authentication_failed',
      uuid: 'u1',
      message: { content: [{ type: 'text', text: 'Invalid API key · Fix external API key' }] },
    }), { toolUseMap: new Map() });
    expect(events).toEqual([{ type: 'error', message: CLAUDE_AUTH_ERROR_MESSAGE, auth: true, keyRejected: true }]);
  });

  it('leaves other API errors as the CLI words them', () => {
    const events = transformMessage(sdk({
      type: 'assistant',
      error: 'rate_limit',
      uuid: 'u1',
      message: { content: [{ type: 'text', text: 'Rate limited' }] },
    }), { toolUseMap: new Map() });
    expect(events).toEqual([{ type: 'assistant_text', text: 'Rate limited', uuid: 'u1', limitNotice: true }]);
  });

  it('points to the Agents settings by their plain name', () => {
    expect(CLAUDE_AUTH_ERROR_MESSAGE).toContain('Settings → Agents');
  });

  it('signs in with `claude auth login`, which also switches account (plain `claude` asks only on first launch)', () => {
    expect(new ClaudeCodeAdapter().cliSignIn.command).toBe('claude auth login');
    expect(CLAUDE_AUTH_ERROR_MESSAGE).toContain('run "claude auth login"');
  });
});

describe('ClaudeCodeAdapter for another Claude account', () => {
  const account = { id: 'claude-account-work', name: 'Work', configDir: '/home/me/.claude-work' };
  const adapter = new ClaudeCodeAdapter(undefined, account);

  // Some tests here give the account a saved key; later tests start without one.
  afterEach(() => { vi.mocked(getApiKey).mockReturnValue(null); });

  it('is its own agent, named after the account', () => {
    expect(adapter.id).toBe('claude-account-work');
    expect(adapter.displayName).toBe('Claude Agent (Work)');
    expect(new ClaudeCodeAdapter().id).toBe('claude-code');
  });

  it("signs in with Claude Code's own command, pointed at the account's folder", () => {
    expect(commandFor(adapter.cliSignIn.command, 'powershell')).toBe("$env:CLAUDE_CONFIG_DIR = '/home/me/.claude-work'; claude auth login; Remove-Item Env:CLAUDE_CONFIG_DIR");
    expect(adapter.authErrorMessage).toContain('Work');
    expect(adapter.authErrorMessage).not.toContain('run "claude');
  });

  it('reads the sign-in in its folder and ignores credentials in Grove\'s environment', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-shell';
    cliAnswers({ stdout: '/usr/bin/claude\n' }, { stdout: '{"loggedIn":true,"authMethod":"claude.ai","email":"me@work.example"}' });
    const status = await adapter.checkPrerequisites();
    expect(status).toMatchObject({ available: true, authenticated: true, email: 'me@work.example' });
    const opts = agentRunMock.mock.calls[0][2] as { env: Record<string, string | undefined>; extendEnv?: boolean };
    expect(opts.env.CLAUDE_CONFIG_DIR).toBe('/home/me/.claude-work');
    expect(opts.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    // The whole environment: the key left out mustn't come back from the
    // one the command would otherwise inherit.
    expect(opts.extendEnv).toBe(false);
  });

  it('is signed out without the CLI, even with a key in the environment', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-shell';
    cliAnswers(new Error('not found'));
    expect(await adapter.checkPrerequisites()).toMatchObject({ available: false, authenticated: false });
  });

  it('runs the agent with the folder and its own saved key, not the shell key', () => {
    vi.mocked(getApiKey).mockReturnValue('sk-work');
    const env = { ...adapter['agentEnv']({ ANTHROPIC_API_KEY: 'sk-shell', PATH: '/bin' }), ...adapter['savedKeyEnv']() };
    expect(env).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/home/me/.claude-work', ANTHROPIC_API_KEY: 'sk-work' });
    expect(getApiKey).toHaveBeenCalledWith('claude-account-work');
  });

  it("leaves the default account's environment as it is", () => {
    const base = { ANTHROPIC_API_KEY: 'sk-shell', PATH: '/bin' };
    expect(new ClaudeCodeAdapter()['agentEnv'](base)).toBe(base);
    expect(new ClaudeCodeAdapter()['cliEnv']()).toEqual({});
  });

  it("edits the account's own MCP configuration", async () => {
    cliAnswers({ stdout: '' });
    await adapter.listConfiguredMcpServers('/repo');
    expect((agentRunMock.mock.calls[0][2] as { env: Record<string, string> }).env.CLAUDE_CONFIG_DIR).toBe('/home/me/.claude-work');
  });

  it("checks a pasted key with Anthropic even when Grove's environment points elsewhere", async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://gateway.example';
    try {
      vi.mocked(net.fetch).mockResolvedValueOnce({ ok: true, status: 200 } as Response);
      expect(await adapter.verifyApiKey('sk-work')).toBe(true);
      // The default account sends its requests to that address, so it can't tell.
      expect(await new ClaudeCodeAdapter().verifyApiKey('sk-default')).toBeNull();
    } finally {
      delete process.env.ANTHROPIC_BASE_URL;
    }
  });

  it("doesn't look for its threads' titles in the default folder", async () => {
    expect(await adapter.getConversationTitle('session-1', '/repo')).toBeNull();
  });
});
