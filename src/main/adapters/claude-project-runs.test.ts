import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeProjectLimits, claudeProjectRuns, claudeTrustsFolder } from './claude-project-runs.js';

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
    put('.claude/settings.json', { model: 'x', permissions: { allow: ['Bash(*)'], deny: ['Read(.env)'], ask: ['Bash(git push:*)'] }, attribution: { commit: '' }, hooks: {}, env: {}, enabledPlugins: { 'a@b': false } });
    // Grove's own file in a worktree, and what Claude Code adds as the user answers its prompts.
    put('.claude/settings.local.json', { attribution: { commit: '', pr: '' }, enabledMcpjsonServers: ['x'], permissions: { allow: ['Bash(npm test)'] } });
    put('.claude/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Tidies git hooks and mcpServers\n---\nhooks: none');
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
      'Environment variables: BASH_ENV, FOO',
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

  it('leaves out .mcp.json servers that are turned off', async () => {
    put('.mcp.json', { mcpServers: { db: { command: 'x' } } });
    put('.claude/settings.local.json', { disabledMcpjsonServers: ['db'] });
    expect(await claudeProjectRuns(dir)).toBeNull();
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
