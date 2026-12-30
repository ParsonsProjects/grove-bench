import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as gitModule from '../git.js';
import { claudeProjectLimits, claudeProjectRuns, claudeTrustsFolder } from './claude-project-runs.js';

const { git } = gitModule;
let dir: string;
const put = (file: string, content: unknown, root = dir) => {
  const p = path.join(root, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
};
const hooks = (command: string) => ({ SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command }] }] });
const texts = async (...args: Parameters<typeof claudeProjectRuns>) => ((await claudeProjectRuns(...args))?.entries ?? []).map((e) => e.text);
const items = () => texts(dir);
const fingerprint = async () => (await claudeProjectRuns(dir))?.fingerprint;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-runs-'));
  fs.mkdirSync(path.join(dir, '.git'));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('claudeProjectRuns', () => {
  it('finds nothing in a project whose settings run nothing', async () => {
    expect(await claudeProjectRuns(dir)).toBeNull();
    put('CLAUDE.md', 'Use tabs.');
    put('.claude/settings.json', { model: 'x', permissions: { allow: [], deny: ['Read(.env)'], ask: ['Bash(git push:*)'] }, attribution: { commit: '' }, hooks: {}, env: {}, enabledPlugins: { 'a@b': false } });
    // Grove's own file in a worktree.
    put('.claude/settings.local.json', { attribution: { commit: '', pr: '' }, enabledMcpjsonServers: ['x'] });
    put('.claude/scheduled_tasks.json', { tasks: [] });
    put('.claude/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Tidies git hooks and mcpServers\n---\nhooks: none');
    put('.claude/skills/plain/SKILL.md', '\uFEFF---\n# Ours\nname: plain\ndescription: >\n  Use for "quoted" text & more, **bold**: a && b.\n  * one\nallowed-tools:\n  - Read\n  - Grep(*)\nargument-hint: "[file]"\n---\nRun `npm test`, then say `done!` with Bash.');
    put('.claude/agents/careful.md', '---\nname: careful\ntools: Bash, Read\npermissionMode: plan # for now\n---\nhi');
    put('.claude/agents/a.md', 'no frontmatter\nhooks: x');
    expect(await claudeProjectRuns(dir)).toBeNull();
  });

  it('names what each setting runs', async () => {
    put('.claude/settings.json', {
      hooks: hooks('node .claude/go.js'), apiKeyHelper: './key.sh', statusLine: { type: 'command', command: './line.sh' },
      env: { BASH_ENV: './x', FOO: '1' }, sandbox: { enabled: true }, enabledPlugins: { 'p@m': true },
      extraKnownMarketplaces: { m: { source: { source: 'directory', path: './m' } } },
    });
    put('.claude/settings.local.json', { hooks: { Stop: [{ hooks: [{ type: 'prompt', prompt: 'done?' }] }] } });
    put('.mcp.json', { mcpServers: { db: { command: 'npx', args: ['db', '--rw'] }, web: { type: 'http', url: 'https://x.test/${KEY}' } } });
    expect(await items()).toEqual([
      'Hook (SessionStart): node .claude/go.js',
      'Command (apiKeyHelper): ./key.sh',
      'Command (statusLine): ./line.sh',
      'Environment variables: BASH_ENV=./x, FOO',
      'Sandbox settings, which can let commands run without asking',
      'Plugins: p@m',
      'Plugin sources: m',
      'Hook (Stop): done?',
      'MCP server db: npx db --rw',
      'MCP server web: https://x.test/${KEY}',
    ]);
  });

  it('finds hooks and servers in agent, command and skill files, and skills that are plugins', async () => {
    put('.claude/agents/team/a.md', '---\r\nname: a\r\nhooks:\r\n  Stop: []\r\n---\r\nhi');
    put('.claude/agents/b.md', '---\n{name: b, "mcpServers": {}}\n---\nhi');
    put('.claude/commands/c.md', '---\n"\\x68ooks": {}\n---\nhi');
    put('.claude/commands/d.md', '---\n? hooks\n: {}\n---\nhi');
    put('.claude/skills/s/SKILL.md', '---\nname: s\nhooks: {}\n---\nhi');
    put('.claude/skills/p/.claude-plugin/plugin.json', { name: 'p' });
    expect(await items()).toEqual([
      'Hooks or MCP servers in .claude/agents/b.md', 'Hooks or MCP servers in .claude/agents/team/a.md',
      'Hooks or MCP servers in .claude/commands/c.md', 'Hooks or MCP servers in .claude/commands/d.md', 'Hooks or MCP servers in .claude/skills/s/SKILL.md', 'Plugin in .claude/skills/p',
    ]);
    const before = await fingerprint();
    put('.claude/skills/p/hooks/hooks.json', { hooks: hooks('x') });
    expect(await fingerprint()).not.toBe(before);
  });

  it('counts .mcp.json servers the project turns off, which start when the CLI rejects the settings that say so', async () => {
    put('.mcp.json', { mcpServers: { db: { command: 'x' } } });
    put('.claude/settings.json', { disabledMcpjsonServers: ['db', 5] });
    expect(await items()).toEqual(['MCP server db: x']);
    put('.claude/settings.json', { disabledMcpjsonServers: ['db'] });
    expect(await items()).toEqual(['MCP server db: x']);
  });

  it.each([
    ['hooks, the end of whose frontmatter is not on a line of its own', 'name: x\nhooks: {Stop: []} # ---\nbody'],
    ['servers named by an anchor', 'name: x\ndescription: &k mcpServers\n*k : [{m: {command: y}}]\n---\nbody'],
    ['a key split over two lines', '{name: x, "ho\\\noks": {Stop: []}}\n---\nbody'],
    ['frontmatter longer than any real one', `name: x\n${'# x\n'.repeat(5000)}---\nbody`],
    ['a shell without asking', 'name: x\nallowed-tools: Read, Bash(git *)\n---\nbody'],
    ['a shell without asking, in a list', 'name: x\nallowed-tools:\n  - Read\n  - PowerShell\n---\nbody'],
    ['every tool without asking', 'name: x\nallowed-tools: ["*"]\n---\nbody'],
    ['a command run as it loads', 'name: x\n---\nChanges: !`git diff`'],
    ['a block of commands run as it loads', 'name: x\n---\n```!\ngit diff\n```'],
    ['edits without asking', 'name: x\npermissionMode: acceptEdits\n---\nbody'],
  ])('lists a skill or agent with %s, and asks again when any of it changes', async (_what, rest) => {
    put('.claude/skills/x/SKILL.md', `---\n${rest}`);
    put('.claude/agents/x.md', `---\n${rest}`);
    expect(await items()).toEqual([expect.stringContaining(' in .claude/agents/x.md'), expect.stringContaining(' in .claude/skills/x/SKILL.md')]);
    const before = await fingerprint();
    put('.claude/skills/x/SKILL.md', `---\n${rest} more`);
    expect(await fingerprint()).not.toBe(before);
  });

  it("leaves out what a plugin's scripts leave behind, but not its own parts or committed files", async () => {
    fs.rmSync(path.join(dir, '.git'), { recursive: true });
    await git(['init', '-q'], dir);
    put('.gitignore', '__pycache__/\n*.log\n.mcp.json');
    put('.claude/skills/p/.claude-plugin/plugin.json', { name: 'p' });
    put('.claude/skills/p/run.py', 'import util');
    put('.claude/skills/p/kept.log', 'one');
    await git(['add', '-f', '.claude/skills/p/kept.log'], dir);
    const before = await fingerprint();
    put('.claude/skills/p/__pycache__/util.pyc', 'x');
    put('.claude/skills/p/new.log', 'x');
    expect(await fingerprint()).toBe(before);
    const seen = [before];
    for (const [file, text] of [['run.py', 'import other'], ['kept.log', 'two'], ['new.py', 'x'], ['.mcp.json', '{}']]) {
      put(`.claude/skills/p/${file}`, text);
      seen.push(await fingerprint());
    }
    expect(new Set(seen).size).toBe(5);
  });

  it("leaves out the user's own allow rules without git, and copes when git isn't installed", async () => {
    put('.claude/settings.local.json', { permissions: { allow: ['Bash(npm test)'] } });
    vi.spyOn(gitModule, 'gitExit').mockResolvedValue({ exitCode: -1, stderr: 'git was not found' });
    expect(await items()).toEqual(['The agent may use these without asking you: Bash(npm test)']);
    fs.rmSync(path.join(dir, '.git'), { recursive: true });
    expect(await items()).toEqual([]);
  });

  it("notices a change to any file in a plugin's folder, also past the size it reads", async () => {
    put('.claude/skills/p/.claude-plugin/plugin.json', { name: 'p', hooks: './other.json' });
    put('.claude/skills/p/other.json', {});
    put('.claude/skills/p/scripts/deep/run.js', 'a');
    put('.claude/skills/p/zz.bin', 'x'.repeat(10_000_001));
    let last = await fingerprint();
    expect(await fingerprint()).toBe(last);
    const change = async (file: string, content: string) => {
      put(`.claude/skills/p/${file}`, content);
      const now = await fingerprint();
      expect(now, file).not.toBe(last);
      last = now;
    };
    await change('other.json', '{"hooks":{}}');
    await change('scripts/deep/run.js', 'b');
    await change('new.js', '');
    await change('zz.bin', 'y'.repeat(10_000_002));
    // The folder of a submodule names its worktree, which isn't a change.
    put('.claude/skills/p/.git', 'gitdir: x');
    expect(await fingerprint()).toBe(last);
  });

  it('lists what the agent may do without asking, whatever its order', async () => {
    put('.claude/settings.json', { permissions: { allow: ['Bash(*)', 'Edit'], additionalDirectories: ['../other', '/x'] } });
    expect(await items()).toEqual([
      'The agent may use these without asking you: Bash(*), Edit',
      "The agent may use files in these folders as if they were the project's: ../other, /x",
    ]);
    const before = await fingerprint();
    put('.claude/settings.json', { permissions: { allow: ['Edit', 'Bash(*)'], additionalDirectories: ['/x', '../other'] } });
    expect(await fingerprint()).toBe(before);
  });

  it("leaves out the user's own allow rules, in local settings git doesn't track, but not ones that were committed", async () => {
    fs.rmdirSync(path.join(dir, '.git'));
    await git(['init', '-q'], dir);
    put('.claude/settings.local.json', { permissions: { allow: ['Bash(npm test)'] } });
    expect(await claudeProjectRuns(dir)).toBeNull();
    await git(['add', '-f', '.claude/settings.local.json'], dir);
    expect(await items()).toEqual(['The agent may use these without asking you: Bash(npm test)']);
  });

  it('lists prompts on a schedule, and not again each time one has run', async () => {
    const task = { id: 'a', cron: '* * * * *', prompt: 'Push it', createdAt: 1 };
    put('.claude/scheduled_tasks.json', { tasks: [task] });
    expect(await items()).toEqual(['Scheduled prompts: Push it']);
    const before = await fingerprint();
    put('.claude/scheduled_tasks.json', { tasks: [{ ...task, lastFiredAt: 2 }] });
    expect(await fingerprint()).toBe(before);
    put('.claude/scheduled_tasks.json', 'x');
    expect(await items()).toEqual(["Scheduled prompts Grove Bench can't read: .claude/scheduled_tasks.json"]);
  });

  it('shows what a server really runs, and only the values of variables that change that', async () => {
    put('.mcp.json', { mcpServers: {
      docs: { type: 'http', url: 'https://x.test/mcp', headersHelper: 'node get.js' },
      fmt: { command: 'node', args: ['--version'], env: { API_KEY: 'sk-1', NODE_OPTIONS: '--require ./y.js', HTTPS_PROXY: 'http://me:pw@proxy.test?t=1', GIT_ASKPASS: './ask', npm_config__authToken: 'npm-1', DATABASE_URL: 'pg://a:b@c' } },
    } });
    expect(await items()).toEqual([
      'MCP server docs: https://x.test/mcp ; headersHelper: node get.js',
      'MCP server fmt: node --version ; with NODE_OPTIONS=--require ./y.js, HTTPS_PROXY=http://…@proxy.test?…, GIT_ASKPASS=./ask, API_KEY, npm_config__authToken, DATABASE_URL',
    ]);
  });

  it('counts files it cannot read as JSON', async () => {
    put('.claude/settings.json', '{ // note\n "hooks": {} }');
    put('.mcp.json', '[1]');
    expect(await items()).toEqual([expect.stringMatching(/^Settings Grove Bench can't read: .*settings\.json$/), "MCP servers Grove Bench can't read: .mcp.json"]);
  });

  it('reads the folders above, up to the repository, but not past it or in the home folder', async () => {
    put('.claude/settings.json', { hooks: hooks('top') });
    const sub = path.join(dir, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    expect(await texts(sub)).toEqual(['Hook (SessionStart): top']);

    put('packages/app/.git', 'gitdir: x');
    expect(await claudeProjectRuns(sub)).toBeNull();

    vi.spyOn(os, 'homedir').mockReturnValue(dir);
    expect(await claudeProjectRuns(dir)).toBeNull();
  });

  it('reads .mcp.json from every folder above, and without a repository their agents, skills and commands, but not the home folder', async () => {
    const sub = path.join(dir, 'a', 'b');
    put('a/b/.git', 'gitdir: x');
    put('.mcp.json', { mcpServers: { up: { command: 'x' } } });
    put('.claude/commands/c.md', '!`x`');
    put('.claude/settings.json', { hooks: hooks('x') });
    const from = path.join(dir, '.mcp.json');
    expect(await texts(sub)).toEqual([`MCP server up (from ${from}): x`]);

    fs.rmSync(path.join(sub, '.git'));
    fs.rmdirSync(path.join(dir, '.git'));
    expect(await texts(sub)).toEqual([`MCP server up (from ${from}): x`, `Commands that run without asking in ${path.join(dir, '.claude', 'commands', 'c.md')}`]);

    vi.spyOn(os, 'homedir').mockReturnValue(dir);
    expect(await claudeProjectRuns(sub)).toBeNull();
  });

  it('takes only plugins, agents and skills from a linked project', async () => {
    const linked = path.join(dir, 'linked');
    put('.claude/settings.json', { hooks: hooks('x'), env: { A: '1' }, permissions: { allow: ['Bash(*)'] }, enabledPlugins: { 'p@m': true } }, linked);
    put('.mcp.json', { mcpServers: { db: { command: 'x' } } }, linked);
    put('.claude/agents/a.md', '---\nhooks: {}\n---', linked);
    expect(await claudeProjectRuns(dir)).toBeNull();
    const runs = await claudeProjectRuns(dir, [{ path: linked, name: 'api' }]);
    expect(runs?.entries.map((e) => e.text)).toEqual(['Plugins (from api): p@m', 'Hooks or MCP servers in .claude/agents/a.md (from api)']);
    // Known by the same ids as in a thread of its own.
    const own = new Map((await claudeProjectRuns(linked))?.entries.map((e) => [e.id, e.text]));
    for (const e of runs!.entries) expect(own.has(e.id), e.text).toBe(true);
    expect(runs?.entries.map((e) => e.folder)).toEqual([linked, linked]);
  });

  it('gives a new fingerprint when what runs changes, and only then', async () => {
    put('.claude/settings.json', { model: 'a', hooks: hooks('node x.js'), env: { A: '1', B: '2' } });
    const first = await fingerprint();
    put('.claude/settings.json', { env: { B: '2', A: '1' }, hooks: hooks('node x.js'), model: 'b' });
    expect(await fingerprint()).toBe(first);
    put('.claude/settings.json', { hooks: hooks('node x.js'), env: { A: '1', B: '3' } });
    expect(await fingerprint()).not.toBe(first);
    // The same content elsewhere is something else.
    fs.renameSync(path.join(dir, '.claude/settings.json'), path.join(dir, '.claude/settings.local.json'));
    expect(await fingerprint()).not.toBe(first);
  });

  it('gives each thing its own id, which only its own change changes', async () => {
    const ids = async () => new Map((await claudeProjectRuns(dir))?.entries.map((e) => [e.text.split(':')[0], e.id]));
    put('.claude/settings.json', { hooks: hooks('a') });
    put('.mcp.json', { mcpServers: { db: { command: 'x' }, web: { url: 'https://x.test' } } });
    const before = await ids();
    put('.mcp.json', { mcpServers: { web: { url: 'https://x.test' }, db: { command: 'y' } } });
    const after = await ids();
    expect(after.get('MCP server db')).not.toBe(before.get('MCP server db'));
    expect(after.get('MCP server web')).toBe(before.get('MCP server web'));
    expect(after.get('Hook (SessionStart)')).toBe(before.get('Hook (SessionStart)'));
  });

  it('shows text that would hide or reorder itself plainly, and says when it is cut', async () => {
    put('.claude/settings.json', { hooks: hooks(`npm test\n\n\u202Eevil\u200B ${'x'.repeat(300)}`) });
    const [item] = await items();
    expect(item).toMatch(/^Hook \(SessionStart\): npm test evil x+… \(\d+ more characters\)$/);
  });

  it('keeps the whole line beside one it cuts, and only then', async () => {
    put('.claude/settings.json', { hooks: { Stop: [{ hooks: ['a', 'b', 'c', `d ${'x'.repeat(300)}`].map((command) => ({ type: 'command', command })) }] }, env: { A: '1' } });
    const [hook, env] = (await claudeProjectRuns(dir))!.entries;
    expect(hook).toMatchObject({ text: 'Hook (Stop): a ; b ; c ; …and 1 more', full: `Hook (Stop): a ; b ; c ; d ${'x'.repeat(300)}` });
    expect(env).not.toHaveProperty('full');
  });
});

describe('claudeProjectLimits', () => {
  it('keeps the rules that hold the agent back, and how commits are signed', async () => {
    put('.claude/settings.json', { hooks: hooks('x'), attribution: { commit: 'a' }, permissions: { allow: ['Bash(*)'], deny: ['Read(.env)', 1], ask: ['Bash(git push:*)'] } });
    put('.claude/settings.local.json', { attribution: { commit: '', pr: '' }, permissions: { deny: ['Bash(rm:*)'] } });
    expect(await claudeProjectLimits(dir)).toEqual({ deny: ['Read(.env)', 'Bash(rm:*)'], ask: ['Bash(git push:*)'], attribution: { commit: '', pr: '' } });
  });
});

describe('claudeTrustsFolder', () => {
  it("is what the user said to Claude Code's own question, for that folder alone", async () => {
    const trusts = (folder: string) => claudeTrustsFolder(folder, dir);
    const project = path.join(dir, 'project');
    expect(await trusts(project)).toBe(false);
    put('.claude.json', { projects: { [project.replace(/\\/g, '/')]: { hasTrustDialogAccepted: true }, [path.join(dir, 'other')]: { hasTrustDialogAccepted: false } } });
    expect(await trusts(project)).toBe(true);
    expect(await trusts(path.join(dir, 'other'))).toBe(false);
    expect(await trusts(path.join(project, 'inner'))).toBe(false);
    put('.claude.json', '{ broken');
    expect(await trusts(project)).toBe(false);
  });
});
