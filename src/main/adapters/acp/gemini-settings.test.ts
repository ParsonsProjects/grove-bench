import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { noSubagentsArgs, parseJsonWithComments } from './gemini-settings.js';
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

describe('noSubagentsArgs', () => {
  const policy = () => path.join(dir, 'grove', 'gemini-no-subagents.toml');

  it('adds a policy that denies subagents, for a Gemini CLI thread', () => {
    const gemini = ACP_PRESETS.find((p) => p.id === 'gemini-cli')!;
    expect(gemini.spawnArgs!(env)).toEqual(['--admin-policy', policy()]);
    expect(fs.readFileSync(policy(), 'utf8')).toMatch(/toolName = "invoke_agent"\ndecision = "deny"\npriority = 999/);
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
