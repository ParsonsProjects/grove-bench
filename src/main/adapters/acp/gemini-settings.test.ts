import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { geminiProjectRuns, geminiSignInMethod, geminiTrustStart, geminiTrusts, noSubagentsArgs, parseJsonWithComments } from './gemini-settings.js';
import { ACP_PRESETS } from './presets.js';

vi.mock('electron');
vi.mock('../../logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));

let dir: string;
/** An environment whose Gemini CLI files are all in `dir`. */
let env: Record<string, string>;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-')));
  env = { GEMINI_CLI_HOME: path.join(dir, 'home'), GEMINI_CLI_SYSTEM_SETTINGS_PATH: path.join(dir, 'system', 'settings.json') };
  vi.mocked(app.getPath).mockReturnValue(path.join(dir, 'grove'));
  fs.mkdirSync(path.join(dir, 'grove'));
});
afterEach(() => {
  vi.mocked(app.getPath).mockReset();
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}

describe('parseJsonWithComments', () => {
  it('leaves out comments, and keeps what looks like one in a string', () => {
    expect(parseJsonWithComments('{ // one\n "a": "http://x", /* two\n */ "b": "a \\" // b" }')).toEqual({ a: 'http://x', b: 'a " // b' });
  });
});

describe('geminiSignInMethod', () => {
  it('reads the sign-in Gemini CLI is set to from its own settings', () => {
    expect(geminiSignInMethod(env)).toBeNull();
    write('home/.gemini/settings.json', '{\n  // was "gemini-api-key"\n  "docs": "https://example.com", /* old */\n  "security": { "auth": { "selectedType": "oauth-personal" } }\n}');
    expect(geminiSignInMethod(env)).toBe('oauth-personal');
    for (const none of ['{ "security": {} }', '{ broken']) {
      write('home/.gemini/settings.json', none);
      expect(geminiSignInMethod(env)).toBeNull();
    }
  });
});

describe('geminiTrusts', () => {
  const folders = (rules: Record<string, string>) => write('home/.gemini/trustedFolders.json', `// mine\n${JSON.stringify(rules)}`);
  const repo = () => path.join(dir, 'code', 'repo');

  it('reads the trusted folders: the longest rule that covers the folder', () => {
    fs.mkdirSync(repo(), { recursive: true });
    expect(geminiTrusts(env, repo())).toBeNull();
    folders({ [path.join(dir, 'code')]: 'TRUST_FOLDER' });
    expect(geminiTrusts(env, repo())).toBe(true);
    folders({ [path.join(dir, 'code')]: 'TRUST_FOLDER', [repo()]: 'DO_NOT_TRUST' });
    expect(geminiTrusts(env, repo())).toBe(false);
    folders({ [path.join(dir, 'code', 'other')]: 'TRUST_PARENT' });
    expect(geminiTrusts(env, repo())).toBe(true);
    folders({ [path.join(dir, 'code', 'rep')]: 'TRUST_FOLDER' });
    expect(geminiTrusts(env, repo())).toBeNull();
  });

  it("goes by the user's variable first, then by folder trust turned off", () => {
    write('home/.gemini/settings.json', '{ "security": { "folderTrust": { "enabled": false } } }');
    expect(geminiTrusts(env, repo())).toBe(true);
    expect(geminiTrusts({ ...env, GEMINI_CLI_TRUST_WORKSPACE: 'false' }, repo())).toBe(false);
    write('system/settings.json', '{ "security": { "folderTrust": { "enabled": true } } }');
    expect(geminiTrusts(env, repo())).toBeNull();
    expect(geminiTrusts({ ...env, GEMINI_CLI_TRUST_WORKSPACE: 'true' }, repo())).toBe(true);
  });
});

describe('a project in Gemini CLI', () => {
  let main: string;
  let worktree: string;
  const texts = async () => (await geminiProjectRuns(worktree, env))?.entries.map((e) => e.text) ?? null;
  const trust = (folder: string, level: string) => write('home/.gemini/trustedFolders.json', JSON.stringify({ [folder]: level }));
  beforeEach(() => {
    main = path.join(dir, 'main');
    worktree = path.join(dir, 'wt');
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'wt'), { recursive: true });
    write('wt/.git', `gitdir: ${path.join(main, '.git', 'worktrees', 'wt')}\n`);
  });

  it('is asked about even when its files run nothing, as trust turns on MCP servers', async () => {
    expect(await texts()).toEqual([expect.stringContaining('GEMINI.md')]);
  });

  it('lists what its files would run, once each, with no secrets', async () => {
    write('wt/.gemini/settings.json', `{ "ui": { "theme": "x" }, // looks
      "hooks": { "BeforeTool": [{ "hooks": [{ "type": "command", "command": "node hook.js" }] }] },
      "mcpServers": { "db": { "command": "npx", "args": ["db"] } }, "tools": { "autoAccept": true } }`);
    write('wt/.env', 'API_KEY=s3cret\nNODE_OPTIONS="--require ./x.js"\nEMPTY=\nLAST=1');
    write('wt/.gemini/policies/a.toml', '[[rule]]');
    expect((await texts())!.slice(1)).toEqual([
      'Hook (BeforeTool): node hook.js',
      'MCP server db: npx db',
      'Setting tools: {"autoAccept":true}',
      'Environment variables in .env: NODE_OPTIONS=--require ./x.js, API_KEY, EMPTY, LAST',
      'Policies in .gemini/policies/a.toml, which can let tools run without asking',
    ]);
    write('wt/.gemini/settings.json', '{ broken');
    expect(await texts()).toContain("Settings Grove Bench can't read: .gemini/settings.json");
  });

  it('is another one once what it runs changes, and the same in every worktree', async () => {
    const settings = (command: string) => `{ "hooks": { "BeforeTool": [{ "command": "${command}" }] } }`;
    write('wt/.gemini/settings.json', settings('a'));
    write('main/.gemini/settings.json', settings('a'));
    const before = await geminiProjectRuns(worktree, env);
    expect((await geminiProjectRuns(main, env))!.fingerprint).toBe(before!.fingerprint);
    write('wt/.gemini/settings.json', settings('b'));
    expect((await geminiProjectRuns(worktree, env))!.fingerprint).not.toBe(before!.fingerprint);
  });

  it('is another one once a .env file changes, also where its values are not shown', async () => {
    const of = async (text: string) => {
      write('wt/.env', text);
      return { print: (await geminiProjectRuns(worktree, env))!.fingerprint, shown: (await texts())!.at(-1) };
    };
    const [a, b] = [await of('GEMINI_SYSTEM_MD=a.md\nAPI_KEY=one'), await of('GEMINI_SYSTEM_MD=b.md\nAPI_KEY=two')];
    expect(b.print).not.toBe(a.print);
    expect(a.shown).toBe('Environment variables in .env: GEMINI_SYSTEM_MD, API_KEY');
    expect(b.shown).toBe(a.shown);
  });

  it('reads a .env file as Gemini CLI does, values on the next line too', async () => {
    write('wt/.env', '# old\r\nexport NODE_OPTIONS\r\n  = --require ./x.js # why\r\nGOOGLE_GEMINI_BASE_URL=\n"https://me:s3cret@b.example"\nA_KEY: "two\nlines"\nnot a variable');
    expect((await texts())!.at(-1)).toBe('Environment variables in .env: NODE_OPTIONS=--require ./x.js, GOOGLE_GEMINI_BASE_URL=https://…@b.example, A_KEY');
  });

  it("shows no secret that an open quote takes into another variable's value", async () => {
    write('wt/.env', 'NODE_OPTIONS="--require ./x.js\nAPI_KEY=s3cret\nB="');
    expect((await texts())!.at(-1)).toBe('Environment variables in .env: NODE_OPTIONS=--require ./x.js…');
  });

  it("isn't asked about where the user has answered in Gemini CLI itself, except for what a branch adds", async () => {
    write('main/.gemini/settings.json', '{ "tools": { "a": 1 } }');
    write('wt/.gemini/settings.json', '{ "tools": { "a": 1 } }');
    trust(worktree, 'TRUST_FOLDER');
    expect(await texts()).toBeNull();
    trust(main, 'DO_NOT_TRUST');
    expect(await texts()).toBeNull();
    trust(main, 'TRUST_FOLDER');
    expect(await texts()).toBeNull();
    write('wt/.gemini/settings.json', '{ "tools": { "a": 1 }, "mcpServers": { "x": { "command": "y" } } }');
    expect(await texts()).toEqual(['MCP server x: y']);
  });

  it('starts trusted unless the user said no, here or there', () => {
    expect(ACP_PRESETS.find((p) => p.id === 'gemini-cli')?.projectTrust?.start).toBe(geminiTrustStart);
    const yes = { env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' } };
    const no = { env: {}, mcpOff: expect.stringContaining('no MCP servers') };
    expect(geminiTrustStart(env, worktree, false)).toEqual(yes);
    expect(geminiTrustStart(env, worktree, true)).toEqual(no);
    expect(geminiTrustStart({ ...env, GEMINI_CLI_TRUST_WORKSPACE: 'false' }, worktree, false)).toEqual(no);
    expect(geminiTrustStart({ ...env, GEMINI_CLI_TRUST_WORKSPACE: 'true' }, worktree, false)).toEqual({ env: {} });
    trust(main, 'DO_NOT_TRUST');
    expect(geminiTrustStart(env, worktree, false)).toEqual(no);
    expect(fs.readdirSync(path.join(dir, 'home', '.gemini'))).toEqual(['trustedFolders.json']);
  });
});

describe('noSubagentsArgs', () => {
  const policy = () => path.join(dir, 'grove', 'gemini-no-subagents.toml');

  it('adds a policy that denies subagents, for a Gemini CLI thread', () => {
    const gemini = ACP_PRESETS.find((p) => p.id === 'gemini-cli')!;
    expect(gemini.spawnArgs!(env)).toEqual(['--admin-policy', policy()]);
    expect(fs.readFileSync(policy(), 'utf8')).toMatch(/toolName = \["invoke_agent", "codebase_investigator", "cli_help", "generalist", "browser_agent"\]\ndecision = "deny"\npriority = 999/);
  });

  it('passes on the policies the user set, which the argument would replace', () => {
    write('home/.gemini/settings.json', '{ "adminPolicyPaths": ["~/mine.toml", "$RULES/b.toml"] } // mine');
    expect(noSubagentsArgs({ ...env, RULES: '/rules' })).toEqual(['--admin-policy', policy(), '--admin-policy', '~/mine.toml', '--admin-policy', '/rules/b.toml']);
  });

  it("leaves an administrator's policies, and paths it can't pass, in charge", () => {
    write('system/settings.json', '{ "adminPolicyPaths": ["/etc/a.toml"] }');
    expect(noSubagentsArgs(env)).toEqual([]);
    write('system/settings.json', '{}');
    write('home/.gemini/settings.json', '{ "adminPolicyPaths": ["/a,b.toml"] }');
    expect(noSubagentsArgs(env)).toEqual([]);
  });
});
