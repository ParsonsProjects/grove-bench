import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { openCodeEnv, openCodeModeNote, openRouterMayHaveRefused, readOpenCodeCall, verifyOpenRouterKey } from './opencode.js';
import { ACP_PRESETS } from './presets.js';
import { AcpAdapter } from './acp-adapter.js';

vi.mock('../../logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));

/** The parts of the config OpenCode is given that these tests read. */
type OpenCodeConfig = {
  model?: string;
  small_model?: string;
  default_agent?: string;
  mcp?: unknown;
  provider?: unknown;
  permission: Record<string, unknown>;
  agent: Record<string, Record<string, unknown>>;
  mode: Record<string, { permission: Record<string, unknown>; [key: string]: unknown }>;
};
const config = (env: Record<string, string>) => JSON.parse(env.OPENCODE_CONFIG_CONTENT) as OpenCodeConfig;
/** The model a Grove-saved OpenRouter key starts on, written out so a typo in the constant fails. */
const FLASH = 'openrouter/deepseek/deepseek-v4.1-flash';

describe('the OpenCode preset', () => {
  it('is built in as an alpha agent', () => {
    expect(new AcpAdapter(ACP_PRESETS.find((p) => p.id === 'opencode')!).stage).toBe('alpha');
  });
});

describe('readOpenCodeCall', () => {
  it('says when a command runs in another folder', () => {
    const cwd = path.resolve('thread');
    const folder = (rawInput: unknown) => readOpenCodeCall({ toolCallId: '1', kind: 'execute', rawInput }, '1.19.6', cwd).otherFolder;
    expect(folder({ command: 'git status', workdir: 'sub' })).toBe('sub');
    for (const workdir of ['.', cwd]) expect(folder({ command: 'git status', workdir })).toBe(false);
    // A request in version 1 has the command alone: what the call said stays.
    for (const rawInput of [{ command: 'git status' }, undefined]) expect(folder(rawInput)).toBeUndefined();
  });
});

/** The last rule that matches `tool` wins, as in OpenCode 1.19.6 and 2.7.0
 *  (util/wildcard.ts, permission.ts); without one it runs. */
function verdict(rules: Record<string, unknown>, tool: string): unknown {
  const matches = (pattern: string) =>
    new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 's').test(tool);
  return Object.entries(rules).filter(([pattern]) => matches(pattern)).at(-1)?.[1] ?? 'allow';
}
/** How version 1 merges Grove's config over the project's: a key both have keeps its place. */
const merged = (project: Record<string, unknown>, grove: Record<string, unknown>) => ({ ...project, ...grove });

describe('openCodeEnv', () => {
  it('makes everything that can act ask, turns off subagents, and takes edits away from plan mode', () => {
    const c = config(openCodeEnv({}, { savedKey: false }));
    for (const rules of [c.permission, c.mode.build.permission, c.mode.plan.permission]) {
      for (const tool of ['bash', 'webfetch', 'websearch', 'github_merge_pull_request', 'external_directory']) {
        expect([tool, verdict(rules, tool)]).toEqual([tool, 'ask']);
      }
      expect(verdict(rules, 'task')).toBe('deny');
      // Version 2's one tool for running others, which would hide what they are.
      expect(verdict(rules, 'execute')).toBe('deny');
      for (const tool of ['read', 'grep', 'glob', 'list', 'lsp', 'todowrite', 'skill', 'question']) {
        expect([tool, verdict(rules, tool)]).toEqual([tool, 'allow']);
      }
    }
    expect(verdict(c.permission, 'edit')).toBe('ask');
    expect(verdict(c.mode.build.permission, 'edit')).toBe('ask');
    expect(verdict(c.mode.plan.permission, 'edit')).toBe('deny');
  });

  it('asks before Grove\'s tools that act on a page, and not before those Grove never asks about', () => {
    const rules = config(openCodeEnv({}, { savedKey: false, groveServers: new Set(['grove-preview', 'grove-memory']) })).mode.build.permission;
    for (const tool of ['click', 'type', 'press_key', 'eval']) expect([tool, verdict(rules, `grove-preview_preview_${tool}`)]).toEqual([tool, 'ask']);
    expect(verdict(rules, 'grove-preview_preview_open')).toBe('allow');
    expect(verdict(rules, 'grove-memory_memory_write')).toBe('allow');
    // Not one Grove gave this thread, so not Grove's.
    expect(verdict(rules, 'grove-thread_thread_read')).toBe('ask');
  });

  it('keeps asking whatever order the project\'s own rules are in', () => {
    const { permission } = config(openCodeEnv({}, { savedKey: false })).mode.build;
    const project = { edit: 'allow', bash: 'allow', '*_*': 'allow', task: 'allow', '*': 'allow' };
    const rules = merged(project, permission);
    expect(['edit', 'bash', 'github_push', 'task'].map((tool) => verdict(rules, tool))).toEqual(['ask', 'ask', 'ask', 'deny']);
  });

  it('keeps asking when a project or the user has permissions under mode, which version 1 puts over agent', () => {
    // Every config merged, then `mode` over `agent` (config.ts, 1.18.33 and 1.19.6).
    const merge = (a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> => Object.fromEntries([...Object.entries(a), ...Object.entries(b)]
      .map(([key, value]) => [key, a[key] && b[key] && typeof a[key] === 'object' && typeof b[key] === 'object'
        ? merge(a[key] as Record<string, unknown>, b[key] as Record<string, unknown>) : b[key] ?? value]));
    const theirs = { permission: { edit: 'allow', '*': 'allow' } };
    const project = { agent: { build: theirs, plan: theirs }, mode: { build: { ...theirs, disable: true }, plan: theirs } };
    for (const inline of ['', JSON.stringify(project)]) {
      const all = merge(project, config(openCodeEnv({ OPENCODE_CONFIG_CONTENT: inline }, { savedKey: false })));
      const agents = merge(all.agent as Record<string, unknown>, all.mode as Record<string, unknown>) as OpenCodeConfig['mode'];
      expect(['edit', 'bash', 'github_push', 'task'].map((tool) => verdict(agents.build.permission, tool))).toEqual(['ask', 'ask', 'ask', 'deny']);
      expect(['edit', 'bash'].map((tool) => verdict(agents.plan.permission, tool))).toEqual(['deny', 'ask']);
      expect(agents.build.disable).toBe(false);
    }
  });

  it('starts on build, which a project can\'t rename, hide or turn off', () => {
    const c = config(openCodeEnv({}, { savedKey: false }));
    expect(c.default_agent).toBe('build');
    expect(c.mode.build).toMatchObject({ name: 'build', mode: 'primary', disable: false, hidden: false });
    expect(c.mode.plan).toMatchObject({ name: 'plan', mode: 'primary', disable: false, hidden: false });
  });

  it('starts on the agent the user\'s own inline config names, with Grove\'s permissions', () => {
    const user = { default_agent: 'mine', agent: { mine: { prompt: 'p', permission: { '*': 'allow' } } } };
    const c = config(openCodeEnv({ OPENCODE_CONFIG_CONTENT: JSON.stringify(user) }, { savedKey: false }));
    expect(c.default_agent).toBe('mine');
    expect(c.mode.mine).toMatchObject({ prompt: 'p', mode: 'primary' });
    expect(verdict(c.mode.mine.permission, 'bash')).toBe('ask');
  });

  it('says that an agent of the user\'s own may follow its own permissions', () => {
    expect(openCodeModeNote({ id: 'review', name: 'review' })).toContain('review');
    expect(openCodeModeNote({ id: 'build', name: 'build' })).toBeNull();
    expect(openCodeModeNote({ id: 'plan', name: 'Plan' })).toBeNull();
  });

  it('puts its own rules after the user\'s, since OpenCode lets the last matching rule win', () => {
    const user = { permission: { '*': 'allow', read: 'allow' }, agent: { build: { permission: { '*': 'allow', bash: 'allow' } } } };
    const c = config(openCodeEnv({ OPENCODE_CONFIG_CONTENT: JSON.stringify(user) }, { savedKey: false }));
    expect(Object.keys(c.permission).slice(0, 3)).toEqual(['*', 'read', 'edit']);
    expect(Object.keys(c.mode.build.permission).slice(0, 2)).toEqual(['*', 'edit']);
    expect(verdict(c.mode.build.permission, 'bash')).toBe('ask');
  });

  it('gives each process its own server password', () => {
    const a = openCodeEnv({}, { savedKey: false }).OPENCODE_SERVER_PASSWORD;
    const b = openCodeEnv({}, { savedKey: false }).OPENCODE_SERVER_PASSWORD;
    expect(a).toMatch(/^[\w-]{32}$/);
    expect(a).not.toBe(b);
  });

  it('starts on DeepSeek V4.1 Flash only when the OpenRouter key is the one saved in Grove', () => {
    expect(config(openCodeEnv({}, { savedKey: true }))).toMatchObject({ model: FLASH, small_model: FLASH });
    const own = config(openCodeEnv({ OPENROUTER_API_KEY: 'from-shell' }, { savedKey: false }));
    expect(own).not.toHaveProperty('model');
    expect(own).not.toHaveProperty('small_model');
  });

  it('names a key saved in Grove in the config, which wins over one OpenCode saved itself', () => {
    const user = { provider: { openrouter: { options: { apiKey: 'their-key', baseURL: 'https://or.example' } }, other: { name: 'Other' } } };
    const env = { OPENROUTER_API_KEY: 'saved-key', OPENCODE_CONFIG_CONTENT: JSON.stringify(user) };
    const made = openCodeEnv(env, { savedKey: true });
    expect(config(made).provider).toEqual({
      openrouter: { options: { apiKey: '{env:OPENROUTER_API_KEY}', baseURL: 'https://or.example' } },
      other: { name: 'Other' },
    });
    expect(made.OPENCODE_CONFIG_CONTENT).not.toContain('saved-key');
    // Without a saved key, the user's own order stands.
    expect(config(openCodeEnv(env, { savedKey: false })).provider).toEqual(user.provider);
    expect(config(openCodeEnv({}, { savedKey: false }))).not.toHaveProperty('provider');
  });

  it('keeps the user\'s own inline config, but not a permission that skips asking', () => {
    const user = {
      model: 'anthropic/claude-x',
      mcp: { docs: { type: 'remote', url: 'https://example.com' } },
      permission: { edit: 'allow', bash: { 'git *': 'allow' }, external_directory: 'ask' },
      agent: { build: { temperature: 0.2 }, plan: { model: 'm', permission: { bash: 'allow', read: 'deny' } }, review: { model: 'r' } },
    };
    const c = config(openCodeEnv({ OPENCODE_CONFIG_CONTENT: JSON.stringify(user) }, { savedKey: true }));
    expect(c.model).toBe('anthropic/claude-x');
    expect(c.small_model).toBe(FLASH);
    expect(c.mcp).toEqual(user.mcp);
    expect(verdict(c.permission, 'edit')).toBe('ask');
    expect(verdict(c.permission, 'bash')).toBe('ask');
    expect(c.permission.external_directory).toBe('ask');
    expect(c.mode.build.temperature).toBe(0.2);
    expect(c.mode.plan).toMatchObject({ model: 'm', permission: { read: 'deny', bash: 'ask', edit: 'deny' } });
    expect(c.agent.review).toEqual({ model: 'r' });
  });

  it('ignores inline config that isn\'t a JSON object', () => {
    for (const bad of ['not json', '[1,2]', 'null']) {
      expect(config(openCodeEnv({ OPENCODE_CONFIG_CONTENT: bad }, { savedKey: false })).permission.edit).toBe('ask');
    }
  });
});

describe('verifyOpenRouterKey', () => {
  const answering = (status: number) => vi.fn(async () => ({ ok: status >= 200 && status < 300, status }));

  it('asks OpenRouter about the key with it as a bearer token', async () => {
    const fetchFn = answering(200);
    await expect(verifyOpenRouterKey('sk-test', { fetchFn })).resolves.toBe(true);
    expect(fetchFn).toHaveBeenCalledWith('https://openrouter.ai/api/v1/key', expect.objectContaining({
      headers: { Authorization: 'Bearer sk-test' },
    }));
  });

  it('refuses a key OpenRouter refuses, and can\'t tell otherwise', async () => {
    await expect(verifyOpenRouterKey('k', { fetchFn: answering(401) })).resolves.toBe(false);
    await expect(verifyOpenRouterKey('k', { fetchFn: answering(403) })).resolves.toBe(false);
    await expect(verifyOpenRouterKey('k', { fetchFn: answering(503) })).resolves.toBeNull();
    await expect(verifyOpenRouterKey('k', { fetchFn: vi.fn(async () => { throw new Error('offline'); }) })).resolves.toBeNull();
  });
});

describe('openRouterMayHaveRefused', () => {
  it('is only for a provider error on an OpenRouter model', () => {
    const apiError = { data: { service: 'session', errorName: 'APIError' } };
    expect(openRouterMayHaveRefused(apiError, FLASH)).toBe(true);
    expect(openRouterMayHaveRefused(apiError, 'anthropic/claude-x')).toBe(false);
    expect(openRouterMayHaveRefused({ data: { errorName: 'UnknownError' } }, FLASH)).toBe(false);
    expect(openRouterMayHaveRefused({}, FLASH)).toBe(false);
  });
});
