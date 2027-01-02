/**
 * ClaudeCodeAdapter.start() on a stand-in SDK (setSdkForTests): the options
 * it asks the SDK for, the agent process its spawn hook starts, the events it
 * reads, its tool-call callback and its handle's calls into the query. What
 * those build on (the message transforms, the tool policy, the reasoning
 * options) has its own tests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HostedProcess, type ProcessCommand } from '../process-host-spawn.js';
import { PERMISSION_TIMEOUT_MINUTES } from '../../shared/types.js';

const hosted = vi.hoisted(() => ({ spawnProcess: vi.fn() }));
vi.mock('../process-host.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnProcess: hosted.spawnProcess,
}));
const credentials = vi.hoisted(() => ({ getApiKey: vi.fn((_id: string): string | null => null) }));
vi.mock('../credentials.js', () => credentials);
vi.mock('../logger.js', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
// Grove's tool servers, as the SDK would make them.
const servers = vi.hoisted(() => ({
  createMemoryMcpServer: vi.fn((_operations: unknown) => Promise.resolve({ server: 'grove-memory' })),
  createPreviewMcpServer: vi.fn((_operations: unknown) => Promise.resolve({ server: 'grove-preview' })),
}));
vi.mock('./memory-mcp-server.js', () => ({ createMemoryMcpServer: servers.createMemoryMcpServer }));
vi.mock('./preview-mcp-server.js', () => ({ createPreviewMcpServer: servers.createPreviewMcpServer }));
const toSdkMcpServer = vi.hoisted(() => vi.fn((server: { name: string }) => Promise.resolve({ server: server.name })));
vi.mock('./sdk-mcp.js', () => ({ toSdkMcpServer }));

import { ClaudeCodeAdapter, CONTEXT_1M_BETA, DEFAULT_EFFORT, TURN_STOPPED_REASON, THINKING_LEVEL_TOKENS, editDenyRule, projectEditHook, setSdkForTests, type LearnedModel } from './claude-code.js';
import { STEER_HOLD_MS } from './claude-steers.js';
import { logger } from '../logger.js';
import { ResumeNotFoundError, type AdapterConfig, type AdapterEvent, type AgentQueryHandle, type PermissionRequest, type PermissionResponse } from './types.js';
import type { ClaudeAccount } from './claude-accounts.js';
import type { Options } from '@anthropic-ai/claude-agent-sdk';

/** What start() hands the SDK's query(). */
interface QueryParams {
  prompt: AsyncIterable<unknown>;
  options: Record<string, unknown> & {
    abortController: AbortController;
    env: Record<string, string | undefined>;
    canUseTool: (toolName: string, input: Record<string, unknown>, options: { signal?: AbortSignal; toolUseID: string; decisionReason?: string; decisionReasonType?: string; matchedAskRule?: unknown; suggestions?: unknown[] }) => Promise<unknown>;
    spawnClaudeCodeProcess: (options: { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined>; signal?: AbortSignal }) => HostedProcess;
  };
}

/** A stand-in for the SDK's Query: the messages a test sends it, then its
 *  end, and the controls a handle calls. */
function fakeQuery() {
  const queue: unknown[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const poke = () => { wake?.(); wake = null; };
  const q = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (queue.length > 0) {
          yield queue.shift();
          continue;
        }
        if (ended) return;
        await new Promise<void>((resolve) => { wake = resolve; });
      }
    },
    interrupt: vi.fn(() => Promise.resolve()),
    stopTask: vi.fn((_taskId: string) => Promise.resolve()),
    close: vi.fn(),
    setModel: vi.fn((_model: string) => Promise.resolve()),
    setPermissionMode: vi.fn((_mode: string) => Promise.resolve()),
    setMaxThinkingTokens: vi.fn((_tokens: number | null, _display?: string) => Promise.resolve()),
    applyFlagSettings: vi.fn((_settings: Record<string, unknown>) => Promise.resolve()),
    supportedModels: vi.fn(() => Promise.resolve([])),
    getContextUsage: vi.fn((_opts?: { detail?: string }) => Promise.resolve({ totalTokens: 31_000 })),
    supportedCommands: vi.fn(() => Promise.resolve([] as { name: string; description: string; argumentHint: string; builtin?: boolean }[])),
  };
  return {
    q,
    send(message: unknown) { queue.push(message); poke(); },
    end() { ended = true; poke(); },
  };
}

// No default: a test that hasn't given start() its fake fails at once.
const query = vi.fn<(params: QueryParams) => unknown>();

function config(extra: Partial<AdapterConfig> = {}): AdapterConfig {
  return {
    cwd: '/repo/wt',
    permissionMode: 'default',
    onPermissionRequest: vi.fn(() => Promise.resolve<PermissionResponse>({ behavior: 'deny', message: 'no' })),
    toolAllowRules: [],
    toolDenyRules: [],
    alwaysAllowedTools: new Set(),
    ...extra,
  };
}

/** An adapter with no cached model list. */
const adapter = (account?: ClaudeAccount) => new ClaudeCodeAdapter({ load: () => undefined, save: () => {} }, account);

/** Opus 4.8 as the SDK describes it (modelsFromSdk). */
const OPUS_4_8: LearnedModel = {
  id: 'claude-opus-4-8', label: 'Opus 4.8', alias: 'opus', effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  adaptiveThinking: true, fastMode: true, autoMode: true,
};

/** An adapter whose cached list describes Opus 4.8. */
const describedAdapter = () => new ClaudeCodeAdapter({ load: () => [OPUS_4_8], save: () => {} });

/** Start a query, and what start() asked the SDK for. */
async function start(extra: Partial<AdapterConfig> = {}, on = adapter()) {
  const fake = fakeQuery();
  query.mockImplementationOnce(() => fake.q);
  const started = config(extra);
  const handle = await on.start(started);
  const { prompt, options } = query.mock.calls.at(-1)![0];
  return { handle, fake, prompt, options, config: started };
}

/** Every event until the query ends, or what ended it. */
async function drain(handle: AgentQueryHandle): Promise<AdapterEvent[]> {
  const events: AdapterEvent[] = [];
  for await (const event of handle.events) events.push(event);
  return events;
}

const init = (sessionId: string) => ({
  type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-opus-4-8', tools: [], agents: [], skills: [],
  slash_commands: [], mcp_servers: [], apiKeySource: 'none', cwd: '/repo/wt', permissionMode: 'default', uuid: 'u1',
});

beforeEach(() => {
  setSdkForTests({ query } as never);
  // Reset, not cleared: a fake a failed start() left queued mustn't reach
  // the next test.
  query.mockReset();
  credentials.getApiKey.mockReset().mockReturnValue(null);
  hosted.spawnProcess.mockReset();
  servers.createMemoryMcpServer.mockClear();
  servers.createPreviewMcpServer.mockClear();
});

afterEach(() => {
  setSdkForTests(undefined);
  vi.unstubAllEnvs();
});

describe('ClaudeCodeAdapter.start(): what it asks the SDK for', () => {
  it('a query in the worktree, prompts streamed, with the mode, the tool-call callback and the spawn hook', async () => {
    const { prompt, options } = await start();
    expect(typeof prompt[Symbol.asyncIterator]).toBe('function');
    expect(options).toMatchObject({
      cwd: '/repo/wt',
      includePartialMessages: true,
      forwardSubagentText: true,
      perTaskStopAffordance: true,
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      permissionMode: 'default',
      // No model: the CLI's default, which takes the 1M context beta.
      betas: [CONTEXT_1M_BETA],
    });
    expect(options.abortController).toBeInstanceOf(AbortController);
    expect(typeof options.canUseTool).toBe('function');
    expect(typeof options.spawnClaudeCodeProcess).toBe('function');
    const unset: (keyof Options)[] = [
      'model', 'resume', 'resumeSessionAt', 'forkSession', 'mcpServers', 'onElicitation', 'skills', 'sandbox',
      'settings', 'thinking', 'effort', 'promptSuggestions', 'outputFormat',
    ];
    for (const option of unset) expect(options).not.toHaveProperty(option);
  });

  describe("a project's own settings", () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-start-'));
      fs.mkdirSync(path.join(dir, '.claude'));
      fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] }, permissions: { deny: ['Read(.env)'], ask: ['Bash(git push:*)'] },
      }));
      fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify({ attribution: { commit: '', pr: '' } }));
      fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'Use tabs.');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('are left out when told to, but for the rules that hold the agent back', async () => {
      const { options } = await start({ cwd: dir, skipProjectSettings: true, appendSystemPrompt: 'Grove.', protectedEditRoots: ['/linked'] });
      expect(options.settingSources).toEqual(['user']);
      expect(options.settings).toEqual({
        permissions: { deny: [editDenyRule('/linked'), 'Read(.env)'], ask: ['Bash(git push:*)'] },
        attribution: { commit: '', pr: '' },
      });
      // The CLI doesn't load CLAUDE.md either.
      expect((options.systemPrompt as { append: string }).append).toMatch(/^Grove\.\n\n.*read CLAUDE\.md in the working directory/);
      expect((await start({ cwd: dir, skipProjectSettings: true, customSystemPrompt: 'Mine.' })).options.systemPrompt).toMatch(/^Mine\.\n\n.*CLAUDE\.md/);
    });

    it('are held back when they change under a running agent, unless Grove says otherwise', async () => {
      const onProjectSettingsChange = vi.fn(() => Promise.resolve(false));
      const { options } = await start({ cwd: dir, onProjectSettingsChange });
      const hook = (options.hooks as NonNullable<Options['hooks']>).ConfigChange![0].hooks[0];
      const change = (source: string) => hook({ hook_event_name: 'ConfigChange', source } as never, undefined, { signal: new AbortController().signal });
      for (const source of ['project_settings', 'local_settings', 'skills']) expect(await change(source), source).toMatchObject({ decision: 'block' });
      onProjectSettingsChange.mockRejectedValueOnce(new Error('disk'));
      expect(await change('project_settings')).toMatchObject({ decision: 'block' });
      onProjectSettingsChange.mockResolvedValueOnce(true);
      expect(await change('project_settings')).toEqual({});
      // The user's own, which has the CLI read the project's again.
      expect(await change('user_settings')).toMatchObject({ decision: 'block' });
      onProjectSettingsChange.mockResolvedValueOnce(true);
      expect(await change('user_settings')).toEqual({});
    });

    it('stay held back when effort or speed changes, which waits for the restart', async () => {
      const onProjectSettingsChange = vi.fn(() => Promise.resolve(false));
      const { handle, fake } = await start({ cwd: dir, onProjectSettingsChange });
      fake.q.applyFlagSettings.mockClear();
      await handle.setControl!('effort', 'max');
      onProjectSettingsChange.mockRejectedValueOnce(new Error('disk'));
      await handle.setControl!('speed', 'fast');
      expect(fake.q.applyFlagSettings).not.toHaveBeenCalled();
      onProjectSettingsChange.mockResolvedValue(true);
      await handle.setControl!('effort', 'max');
      expect(fake.q.applyFlagSettings.mock.calls).toEqual([[{ effortLevel: 'max' }]]);
    });

    it("are left out of background requests until the user says to use them", async () => {
      const on = adapter();
      const ask = async (cwd: string) => {
        const fake = fakeQuery();
        query.mockImplementationOnce(() => fake.q);
        void on.generateText('s', 'm', { cwd }).catch(() => {});
        await vi.waitFor(() => expect(query.mock.calls.at(-1)?.[0].options.cwd).toBe(cwd));
        return query.mock.calls.at(-1)![0].options;
      };
      expect((await ask(dir)).settingSources).toEqual(['user']);
      const plain = path.join(dir, 'plain');
      fs.mkdirSync(path.join(plain, '.git'), { recursive: true });
      expect(await ask(plain)).not.toHaveProperty('settingSources');
    });
  });

  it("runs Edit and Read-safe in the SDK's default mode, as its acceptEdits runs rm and cp unasked", async () => {
    expect((await start({ permissionMode: 'acceptEdits' })).options.permissionMode).toBe('default');
    expect((await start({ permissionMode: 'readSafe' })).options.permissionMode).toBe('default');
    expect((await start({ permissionMode: 'plan' })).options.permissionMode).toBe('plan');
  });

  it('replaces the system prompt, or adds to Claude Code\'s', async () => {
    expect((await start({ customSystemPrompt: 'Be brief.' })).options.systemPrompt).toBe('Be brief.');
    expect((await start({ appendSystemPrompt: 'Project notes' })).options.systemPrompt)
      .toEqual({ type: 'preset', preset: 'claude_code', append: 'Project notes' });
  });

  it('starts the model it is given, with the 1M context beta where the model takes it', async () => {
    expect((await start({ model: 'claude-opus-4-8' })).options).toMatchObject({ model: 'claude-opus-4-8', betas: [CONTEXT_1M_BETA] });
    const haiku = (await start({ model: 'claude-haiku-4-5' })).options;
    expect(haiku.model).toBe('claude-haiku-4-5');
    expect(haiku).not.toHaveProperty('betas');
  });

  it('still sends effort, thinking summaries and fast mode for a model the SDK has stopped listing', async () => {
    const on = describedAdapter();
    on.learnModels([{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus', description: 'Opus 5.6 · Best' }] as never);
    const { options } = await start({ model: 'claude-opus-4-8', controls: { thinking: 'adaptive', effort: 'high', speed: 'fast' }, thinkingSummaries: true }, on);
    expect(options).toMatchObject({ model: 'claude-opus-4-8', effort: 'high', thinking: { type: 'adaptive', display: 'summarized' }, settings: { fastMode: true } });
  });

  it('resumes a conversation, and forks it at a rewind point', async () => {
    const resumed = (await start({ resumeSessionId: 's1' })).options;
    expect(resumed.resume).toBe('s1');
    expect(resumed).not.toHaveProperty('forkSession');
    expect((await start({ resumeSessionId: 's1', resumeAtUuid: 'u9' })).options)
      .toMatchObject({ resume: 's1', resumeSessionAt: 'u9', forkSession: true });
    // A rewind point means nothing without a conversation to resume.
    const fresh = (await start({ resumeAtUuid: 'u9' })).options;
    expect(fresh).not.toHaveProperty('resumeSessionAt');
    expect(fresh).not.toHaveProperty('forkSession');
  });

  it('passes on the output format, prompt suggestions and sandbox it is given', async () => {
    const outputFormat = { type: 'json_schema' as const, schema: { type: 'object' } };
    const { options } = await start({ outputFormat, promptSuggestions: true, sandbox: { enabled: true } });
    expect(options).toMatchObject({ outputFormat, promptSuggestions: true, sandbox: { enabled: true } });
  });

  it('turns off the skills it is given by name, leaving the rest to the CLI (no allowlist)', async () => {
    const { options } = await start({ disabledSkills: ['deploy', 'tools:lint'] });
    expect(options.settings).toEqual({ skillOverrides: { deploy: 'off', 'tools:lint': 'off' } });
    expect(options).not.toHaveProperty('skills');
    // With fast mode, both settings go in.
    const fast = (await start({ model: 'claude-opus-4-8', disabledSkills: ['deploy'], controls: { speed: 'fast' } }, describedAdapter())).options;
    expect(fast.settings).toEqual({ fastMode: true, skillOverrides: { deploy: 'off' } });
    expect((await start({ disabledSkills: [] })).options).not.toHaveProperty('settings');
  });

  it('gives the agent folders outside the project, and refuses edits in the ones it must not touch', async () => {
    const { options } = await start({ additionalDirectories: ['/work/b-wt', '/work/shared'], protectedEditRoots: ['/work/b', 'relative/x'] });
    expect(options.additionalDirectories).toEqual(['/work/b-wt', '/work/shared']);
    // A path that isn't absolute can't be a rule; the rest are refused in every mode.
    expect(options.settings).toEqual({ permissions: { deny: ['Edit(//work/b/**)'] } });
    const plain = (await start({ additionalDirectories: [], protectedEditRoots: [] })).options;
    expect(plain).not.toHaveProperty('additionalDirectories');
    expect(plain).not.toHaveProperty('settings');
  });

  it('takes folders as it runs, with the rest of its permission rules', async () => {
    const cfg = { additionalDirectories: [] as string[], protectedEditRoots: ['/work/a'] };
    const { fake, handle, config: held } = await start(cfg);
    Object.assign(held, { additionalDirectories: ['/work/b-wt'], protectedEditRoots: ['/work/a', '/work/b'] });
    expect(await handle.takeFolders!()).toBe(true);
    expect(fake.q.applyFlagSettings).toHaveBeenLastCalledWith({ permissions: { deny: ['Edit(//work/a/**)', 'Edit(//work/b/**)'], additionalDirectories: ['/work/b-wt'] } });
  });

  it("holds an edit in another project, whatever the mode, until that's settled", async () => {
    const beforeProjectEdit = vi.fn(async (): Promise<string | null> => 'Edit it in its worktree');
    const { options } = await start({ beforeProjectEdit, permissionMode: 'auto', toolDenyRules: [{ pattern: 'edit(*.lock)' }] });
    const matcher = (options.hooks as { PreToolUse: { hooks: ((input: unknown, id: string, options: { signal: AbortSignal }) => Promise<{ hookSpecificOutput?: unknown }>)[]; timeout: number }[] }).PreToolUse.at(-1)!;
    // Longer than it may wait itself: Claude Code goes ahead with a call whose hook ran out of time.
    expect(matcher.timeout).toBeGreaterThan((PERMISSION_TIMEOUT_MINUTES + 15) * 60);
    const { signal } = new AbortController();
    const check = (tool_name: string, tool_input: unknown) => matcher.hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'tu1' }, 'tu1', { signal });
    const file = path.resolve('/work/b/a.ts');
    expect(await check('Write', { file_path: file, content: '' })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'Edit it in its worktree' } });
    expect(beforeProjectEdit).toHaveBeenCalledWith([file], { toolUseId: 'tu1', tellsAgent: true }, signal);
    beforeProjectEdit.mockClear();
    expect(await check('Read', { file_path: file })).toEqual({});
    expect(await check('Write', { file_path: path.resolve('/repo/wt/a.ts'), content: '' })).toEqual({});
    // Refused by a rule already.
    expect(await check('Write', { file_path: path.resolve('/work/b/x.lock'), content: '' })).toEqual({});
    expect(beforeProjectEdit).not.toHaveBeenCalled();
    beforeProjectEdit.mockResolvedValueOnce(null);
    expect(await check('Write', { file_path: file, content: '' })).toEqual({});
    beforeProjectEdit.mockRejectedValueOnce(new Error('x'));
    expect(await check('Write', { file_path: file, content: '' })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });

  it('refuses an edit whose project takes too long, before Claude Code goes ahead with it', async () => {
    const out = await projectEditHook(() => new Promise(() => {}), 5)({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: {}, tool_use_id: 't' } as never, 't', { signal: new AbortController().signal });
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('project_link') } });
  });

  it("loads the extra folders' CLAUDE.md only when asked", async () => {
    // Not inherited from the shell running the tests, which may set it.
    vi.stubEnv('CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD', undefined);
    try {
      const asked = (await start({ additionalDirectories: ['/work/b-wt'], additionalDirectoryInstructions: true })).options;
      expect(asked.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD).toBe('1');
      const notAsked = (await start({ additionalDirectories: ['/work/shared'] })).options;
      expect(notAsked.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('turns the reasoning controls into thinking, effort and fast mode', async () => {
    const { options, fake } = await start({ model: 'claude-opus-4-8', controls: { thinking: 'adaptive', effort: 'high', speed: 'fast' }, thinkingSummaries: false }, describedAdapter());
    expect(options).toMatchObject({ thinking: { type: 'adaptive', display: 'omitted' }, effort: 'high', settings: { fastMode: true } });
    // An effort level is sent as it is, with nothing to clear.
    expect(fake.q.applyFlagSettings).not.toHaveBeenCalled();
  });

  it("sends nothing for a model the SDK hasn't described", async () => {
    const { options, fake } = await start({ model: 'claude-opus-4-8', controls: { thinking: 'off', effort: 'high', speed: 'fast' } });
    expect(options).not.toHaveProperty('thinking');
    expect(options).not.toHaveProperty('effort');
    expect(options).not.toHaveProperty('settings');
    expect(fake.q.applyFlagSettings).not.toHaveBeenCalled();
  });

  it("starts Default effort on the model's own default, before the first message goes", async () => {
    let applied!: () => void;
    const fake = fakeQuery();
    fake.q.applyFlagSettings.mockImplementationOnce(() => new Promise<void>((resolve) => { applied = resolve; }));
    query.mockImplementationOnce(() => fake.q);
    const handle = await describedAdapter().start(config({ model: 'claude-opus-4-8', controls: { effort: DEFAULT_EFFORT } }));
    const { prompt, options } = query.mock.calls.at(-1)![0];
    expect(options).not.toHaveProperty('effort');
    // As picking Default mid-thread does (setControl).
    expect(fake.q.applyFlagSettings.mock.calls).toEqual([[{ effortLevel: null }]]);

    handle.sendMessage({ text: 'hello' });
    const first = prompt[Symbol.asyncIterator]().next();
    const early = await Promise.race([first.then(() => 'sent'), new Promise((r) => setTimeout(() => r('held'), 20))]);
    expect(early).toBe('held');
    applied();
    expect((await first).value).toMatchObject({ type: 'user' });
  });

  it('drops a message stopped before the agent was given it, and sends the next', async () => {
    let applied!: () => void;
    const fake = fakeQuery();
    fake.q.applyFlagSettings.mockImplementationOnce(() => new Promise<void>((resolve) => { applied = resolve; }));
    query.mockImplementationOnce(() => fake.q);
    const handle = await describedAdapter().start(config({ model: 'claude-opus-4-8' }));
    const { prompt } = query.mock.calls.at(-1)![0];

    handle.sendMessage({ text: 'oops' });
    expect(await handle.interrupt!()).toBe('unsent');
    expect(fake.q.interrupt).not.toHaveBeenCalled();

    handle.sendMessage({ text: 'what I meant' });
    applied();
    const first = await prompt[Symbol.asyncIterator]().next();
    expect(JSON.stringify(first.value)).toContain('what I meant');
    // From here a Stop goes to the agent.
    expect(await handle.interrupt!()).toBeUndefined();
    expect(fake.q.interrupt).toHaveBeenCalledOnce();
  });

  it("lets the first message go when Default effort can't be applied", async () => {
    const fake = fakeQuery();
    fake.q.applyFlagSettings.mockRejectedValueOnce(new Error('not in streaming mode'));
    query.mockImplementationOnce(() => fake.q);
    const handle = await describedAdapter().start(config({ model: 'claude-opus-4-8' }));
    const { prompt } = query.mock.calls.at(-1)![0];
    handle.sendMessage({ text: 'hello' });
    expect((await prompt[Symbol.asyncIterator]().next()).value).toMatchObject({ type: 'user' });
  });

  it("gives the agent Grove's environment, the saved key over a stale one, and the thread's own variables", async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'stale-shell-key');
    vi.stubEnv('GROVE_TEST_INHERITED', 'kept');
    credentials.getApiKey.mockImplementation((id) => (id === 'claude-code' ? 'saved-key' : null));
    const { env } = (await start({ extraEnv: { GROVE_THREAD: '1' } })).options;
    expect(env).toMatchObject({
      GROVE_TEST_INHERITED: 'kept',
      ANTHROPIC_API_KEY: 'saved-key',
      CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1',
      GROVE_THREAD: '1',
    });
  });

  it("gives another account's agent its own folder, without Grove's sign-ins", async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'default-account-key');
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/home/me/.claude');
    const work = { id: 'claude-account-work', name: 'Work', configDir: '/home/me/.claude-work' };
    const { env } = (await start({}, adapter(work))).options;
    expect(env.CLAUDE_CONFIG_DIR).toBe('/home/me/.claude-work');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
  });

  it("gives another account's agent the key saved for that account", async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'default-account-key');
    credentials.getApiKey.mockImplementation((id) => (id === 'claude-account-work' ? 'work-key' : 'default-key'));
    const work = { id: 'claude-account-work', name: 'Work', configDir: '/home/me/.claude-work' };
    expect((await start({}, adapter(work))).options.env.ANTHROPIC_API_KEY).toBe('work-key');
  });

  it("serves Grove's memory and Preview tools to the agent when the thread has them", async () => {
    const memoryOperations = { memory: true } as unknown as NonNullable<AdapterConfig['memoryOperations']>;
    const previewOperations = { preview: true } as unknown as NonNullable<AdapterConfig['previewOperations']>;
    expect((await start({ memoryOperations })).options.mcpServers).toEqual({ 'grove-memory': { server: 'grove-memory' } });
    expect(servers.createPreviewMcpServer).not.toHaveBeenCalled();
    expect((await start({ memoryOperations, previewOperations })).options.mcpServers).toEqual({
      'grove-memory': { server: 'grove-memory' },
      'grove-preview': { server: 'grove-preview' },
    });
    // Each server with its own operations.
    expect(servers.createMemoryMcpServer.mock.calls.map(([ops]) => ops)).toEqual([memoryOperations, memoryOperations]);
    expect(servers.createPreviewMcpServer.mock.calls[0][0]).toBe(previewOperations);
  });

  it("serves Grove's follow-up tools to the agent when the thread has them", async () => {
    const followUpOperations = { add: vi.fn(), list: vi.fn(), done: vi.fn() } as unknown as NonNullable<AdapterConfig['followUpOperations']>;
    expect((await start({ followUpOperations })).options.mcpServers).toEqual({ 'grove-followups': { server: 'grove-followups' } });
    expect((await start({})).options.mcpServers).toBeUndefined();
  });

  it('holds each tool call for the thread\'s limits, for longer than Grove waits for an answer', async () => {
    const beforeToolUse = vi.fn(() => Promise.resolve<'continue' | 'stop'>('stop'));
    const { options } = await start({ beforeToolUse });
    const [matcher] = (options.hooks as { PreToolUse: { hooks: ((input: unknown, id: string, options: { signal: AbortSignal }) => Promise<unknown>)[]; timeout: number }[] }).PreToolUse;
    expect(matcher.timeout).toBe(PERMISSION_TIMEOUT_MINUTES * 60 + 60);
    const { signal } = new AbortController();
    const decision = await matcher.hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'tu1' }, 'tu1', { signal });
    expect(beforeToolUse).toHaveBeenCalledWith({ toolName: 'Bash', toolUseId: 'tu1' }, signal);
    expect(decision).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: TURN_STOPPED_REASON } });
  });

  describe('what Grove refuses, in every mode', () => {
    const refuses = async (extra: Partial<AdapterConfig>) => {
      const { options } = await start(extra);
      const [matcher] = (options.hooks as { PreToolUse: { hooks: ((input: unknown, id: string) => Promise<unknown>)[]; timeout: number }[] }).PreToolUse;
      // Claude Code goes ahead with a call whose hook ran out of time.
      expect(matcher.timeout).toBeGreaterThan(600);
      return async (tool_name: string, tool_input: Record<string, unknown>) => {
        const [out] = (await Promise.all(matcher.hooks.map((h) => h({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'tu1', agent_id: 'sub-1' }, 'tu1')))) as { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }[];
        return out.hookSpecificOutput ? [out.hookSpecificOutput.permissionDecision, out.hookSpecificOutput.permissionDecisionReason] : null;
      };
    };

    it("holds deny rules over the calls Claude Code doesn't ask about, and a new rule at once", async () => {
      const toolDenyRules = [{ pattern: 'shell(git status*)' }];
      const check = await refuses({ toolDenyRules });
      expect(await check('Bash', { command: 'git status' })).toEqual(['deny', 'Denied by settings rule: shell(git status*)']);
      const env = { file_path: path.resolve('/repo/wt/.env') };
      expect(await check('Read', env)).toBeNull();
      toolDenyRules.push({ pattern: 'read(.env*)' });
      expect(await check('Read', env)).toEqual(['deny', 'Denied by settings rule: read(.env*)']);
    });

    it("holds a linked project's own folder", async () => {
      const root = path.resolve('/linked');
      const check = await refuses({ protectedEditRoots: [root] });
      expect(await check('Write', { file_path: path.join(root, 'a.ts'), content: '' })).toEqual(['deny', expect.stringContaining(root)]);
      expect(await check('Read', { file_path: path.join(root, 'a.ts') })).toBeNull();
    });

    it('holds deny rules in a project linked while it runs', async () => {
      const linkedWorktrees: string[] = [];
      const check = await refuses({ linkedWorktrees, toolDenyRules: [{ pattern: 'edit(src/**)' }, { pattern: 'read(.env)' }], permissionMode: 'auto' });
      const inB = (...parts: string[]) => ({ file_path: path.resolve('/wt/b1', ...parts), content: '' });
      expect(await check('Write', inB('src', 'a.ts'))).toBeNull();
      linkedWorktrees.push(path.resolve('/wt/b1'));
      expect(await check('Write', inB('src', 'a.ts'))).toEqual(['deny', 'Denied by settings rule: edit(src/**)']);
      expect(await check('Read', inB('.env'))).toEqual(['deny', 'Denied by settings rule: read(.env)']);
      expect(await check('Write', inB('docs', 'a.md'))).toBeNull();
    });

    it("asks about a command that can't be split while a deny rule might be inside it", async () => {
      const toolDenyRules = [{ pattern: 'edit(*.lock)' }];
      const check = await refuses({ toolDenyRules, permissionMode: 'auto' });
      const hidden = ['(git push origin main)', 'echo "$(git push origin main)"', 'if true; then git push origin; fi'];
      for (const command of hidden) expect(await check('Bash', { command }), command).toBeNull();
      toolDenyRules.push({ pattern: 'shell(git push*)' });
      for (const command of hidden) expect(await check('Bash', { command }), command).toEqual(['ask', expect.stringContaining('deny rule')]);
      expect(await check('Bash', { command: 'npm test && git status | head -3' })).toBeNull();
      expect(await check('Bash', { command: 'ls; git push' })).toEqual(['deny', expect.any(String)]);
    });

    it("refuses a call it can't check", async () => {
      const check = await refuses({ toolDenyRules: [null as never] });
      expect(await check('Bash', { command: 'ls' })).toEqual(['deny', expect.stringContaining('did not run')]);
    });
  });

  it("puts an MCP server's question to the thread, passing back the content only with an accept", async () => {
    const onElicitation = vi.fn()
      .mockResolvedValueOnce({ action: 'accept', content: { name: 'x' } })
      .mockResolvedValueOnce({ action: 'decline', content: { name: 'ignored' } });
    const { options } = await start({ onElicitation });
    const ask = options.onElicitation as (request: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<unknown>;
    const { signal } = new AbortController();
    const request = { serverName: 'figma', message: 'Which file?', mode: 'form', requestedSchema: { type: 'object' } };

    expect(await ask(request, { signal })).toEqual({ action: 'accept', content: { name: 'x' } });
    expect(onElicitation).toHaveBeenCalledWith({ serverName: 'figma', message: 'Which file?', mode: 'form', requestedSchema: { type: 'object' } }, signal);
    expect(await ask(request, { signal })).toEqual({ action: 'decline' });
  });

  it('reads the model list from the CLI once a run', async () => {
    const on = adapter();
    const first = await start({}, on);
    const second = await start({}, on);
    expect(first.fake.q.supportedModels).toHaveBeenCalledOnce();
    expect(second.fake.q.supportedModels).not.toHaveBeenCalled();
  });

  it('records the context window each listed model reported in a result', async () => {
    const on = adapter();
    on.learnModels([{ value: 'opus', resolvedModel: 'claude-opus-4-8', displayName: 'Opus', description: 'Opus 4.8 · Deep' }] as never);
    const { handle, fake } = await start({ model: 'claude-opus-4-8' }, on);
    fake.send({
      type: 'result', subtype: 'success', is_error: false, result: 'done', duration_ms: 1, num_turns: 1, total_cost_usd: 1,
      modelUsage: { 'claude-opus-4-8': { inputTokens: 10, outputTokens: 1, contextWindow: 1_000_000 } },
    });
    fake.end();
    await drain(handle);
    expect(on.getModels()).toEqual([{ id: 'claude-opus-4-8', label: 'Opus 4.8', family: 'Claude', contextWindow: 1_000_000 }]);
  });
});

describe('ClaudeCodeAdapter.start(): the agent process', () => {
  /** The process the spawn hook starts, as the agent host reports it. Its
   *  label isn't an exe name, so processExe() must come from the command. */
  function spawned(options: QueryParams['options']) {
    const proc = new HostedProcess('the agent');
    const sent: ProcessCommand[] = [];
    proc.connect((command) => sent.push(command));
    hosted.spawnProcess.mockReturnValueOnce(proc);
    expect(options.spawnClaudeCodeProcess({ command: '/opt/sdk/claude', args: ['--output-format', 'stream-json'], cwd: '/repo/wt', env: {} })).toBe(proc);
    proc.receive({ type: 'spawned', id: 1, pid: 4242, launchMs: 5 });
    return { proc, sent };
  }

  it('has nothing to kill before the SDK has started it', async () => {
    const { handle } = await start();
    await expect(handle.killProcessTree!()).resolves.toBeUndefined();
    expect(handle.processId!()).toBeUndefined();
    expect(handle.processExe!()).toBeUndefined();
  });

  it('kills the tree of the process its spawn hook started, saying which pid', async () => {
    const { handle, options } = await start();
    const { proc, sent } = spawned(options);
    expect(hosted.spawnProcess).toHaveBeenCalledWith('/opt/sdk/claude', ['--output-format', 'stream-json'], { cwd: '/repo/wt', env: {} });
    expect(handle.processId!()).toBe(4242);
    expect(handle.processExe!()).toBe('claude.exe');

    const killed = handle.killProcessTree!();
    expect(sent).toEqual([{ type: 'kill-tree' }]);
    proc.receive({ type: 'tree-killed', id: 1, killed: true });
    await expect(killed).resolves.toBe(4242);
  });

  it('says no pid when there was nothing to kill, and passes a failed kill on', async () => {
    const nothing = await start();
    const first = spawned(nothing.options);
    const none = nothing.handle.killProcessTree!();
    first.proc.receive({ type: 'tree-killed', id: 1, killed: false });
    await expect(none).resolves.toBeUndefined();

    const failing = await start();
    const second = spawned(failing.options);
    const failed = failing.handle.killProcessTree!();
    second.proc.receive({ type: 'tree-killed', id: 1, killed: false, failure: 'taskkill 4242 failed: ERROR: Access is denied.' });
    await expect(failed).rejects.toThrow('taskkill 4242 failed: ERROR: Access is denied.');
  });

  it('gives no pid once the process has exited: Windows may give it to another', async () => {
    const { handle, options } = await start();
    const { proc } = spawned(options);
    proc.receive({ type: 'exit', id: 1, code: 0, signal: null });
    expect(handle.processId!()).toBeUndefined();
  });

  it('gives no pid once the process was lost with its host (no exit code, SIGKILL)', async () => {
    const { handle, options } = await start();
    const { proc } = spawned(options);
    proc.lost(true);
    expect(handle.processId!()).toBeUndefined();
  });
});

describe('ClaudeCodeAdapter.start(): the events', () => {
  it('takes the session id from the init message, and passes on what each message means', async () => {
    const { handle, fake } = await start();
    fake.send(init('sess-1'));
    fake.end();
    const events = await drain(handle);
    // Every init opens a turn, which counts from there.
    expect(events).toEqual([{ type: 'turn_started' }, expect.objectContaining({ type: 'system_init', sessionId: 'sess-1' })]);
    expect(handle.getSessionId()).toBe('sess-1');
  });

  it('ends with ResumeNotFoundError when the conversation it resumes is gone', async () => {
    const { handle, fake } = await start({ resumeSessionId: 'gone' });
    fake.send({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['No conversation found with session ID gone'] });
    await expect(drain(handle)).rejects.toBeInstanceOf(ResumeNotFoundError);
  });

  it('passes the same result on as it is when not resuming', async () => {
    const { handle, fake } = await start();
    fake.send({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['No conversation found with session ID gone'] });
    fake.end();
    await expect(drain(handle)).resolves.toEqual([expect.objectContaining({
      type: 'result', subtype: 'error_during_execution', isError: true, errors: ['No conversation found with session ID gone'],
    })]);
  });

  // A resumed conversation's background commands ended with the last process:
  // the CLI reports that as a turn of its own, ahead of the prompt's.
  describe("the empty turn about the last process's background commands", () => {
    const empty = { type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 0, duration_ms: 1, total_cost_usd: 6, modelUsage: {}, origin: { kind: 'task-notification' } };
    const answer = { ...empty, result: 'done', num_turns: 1, total_cost_usd: 7, origin: undefined };
    const prior = { resumeSessionId: 's1', priorCostUsd: 5, priorTokens: { input: 0, output: 0 } };
    const ends = (events: AdapterEvent[]) => events.filter((e) => e.type === 'result' || e.type === 'turn_empty');

    it("doesn't end the turn of a prompt sent meanwhile, whose own result carries any cost", async () => {
      const { handle, fake } = await start(prior);
      handle.sendMessage({ text: 'carry on' });
      for (const m of [init('s1'), empty, init('s1'), answer]) fake.send(m);
      fake.end();
      expect(ends(await drain(handle))).toEqual([expect.objectContaining({ type: 'result', result: 'done', totalCostUsd: 2, sessionCostUsd: 7 })]);
    });

    it('ends without a result when no prompt is waiting', async () => {
      const { handle, fake } = await start(prior);
      for (const m of [init('s1'), empty]) fake.send(m);
      fake.end();
      expect(ends(await drain(handle))).toEqual([{ type: 'turn_empty' }]);
    });

    it('ends without one again once the prompt has had its result', async () => {
      const { handle, fake } = await start(prior);
      handle.sendMessage({ text: 'carry on' });
      for (const m of [init('s1'), answer, init('s1'), empty]) fake.send(m);
      fake.end();
      expect(ends(await drain(handle)).map((e) => e.type)).toEqual(['result', 'turn_empty']);
    });

    it('ends without one when the prompt was stopped before the agent was given it', async () => {
      const fake = fakeQuery();
      // Holds the prompt back, as Default effort does until it is applied.
      fake.q.applyFlagSettings.mockImplementationOnce(() => new Promise<void>(() => {}));
      query.mockImplementationOnce(() => fake.q);
      const handle = await describedAdapter().start(config({ model: 'claude-opus-4-8', ...prior }));
      handle.sendMessage({ text: 'oops' });
      expect(await handle.interrupt!()).toBe('unsent');
      for (const m of [init('s1'), empty]) fake.send(m);
      fake.end();
      expect(ends(await drain(handle))).toEqual([{ type: 'turn_empty' }]);
    });

    it('is told from a turn about a task that did something, or one that says why it did not run', async () => {
      const { handle, fake } = await start(prior);
      handle.sendMessage({ text: 'carry on' });
      for (const m of [{ ...empty, num_turns: 1, result: 'The build is done.' }, { ...empty, result: 'Blocked by a hook' }]) fake.send(m);
      fake.end();
      expect(ends(await drain(handle)).map((e) => e.type)).toEqual(['result', 'result']);
    });
  });

  it('reports the prompts Claude schedules for itself as they change', async () => {
    const { handle, fake, options } = await start({ resumeSessionId: 's1', scheduledPrompts: [{ id: 'old', recurring: true }] });
    fake.send({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'tu1', name: 'ScheduleWakeup', input: { delaySeconds: 1200 } }] } });
    fake.send({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Next wakeup scheduled' }] }, tool_use_result: { scheduledFor: 5000 } });
    const events = handle.events[Symbol.asyncIterator]();
    const next = async () => {
      for (;;) {
        const { value } = await events.next() as { value: AdapterEvent };
        if (value.type === 'scheduled_prompts') return value.prompts;
      }
    };
    const wakeup = { id: 'wakeup', dueAt: 5000, untilExit: true };
    expect(await next()).toEqual([{ id: 'old', recurring: true }, wakeup]);

    // The next turn ends with the old one deleted, and the wakeup listed.
    const [stop] = (options.hooks as NonNullable<Options['hooks']>).Stop![0].hooks;
    const answered = await stop({ hook_event_name: 'Stop', session_crons: [{ id: 'c9', recurring: false, schedule: '1 2 3 4 *', prompt: '' }] } as never, undefined, { signal: new AbortController().signal });
    expect(answered).toEqual({});
    fake.send(init('s1'));
    expect(await next()).toEqual([wakeup]);
  });

  it('stops reading once aborted', async () => {
    const { handle, fake, options } = await start();
    handle.abort();
    expect(options.abortController.signal.aborted).toBe(true);
    fake.send(init('sess-1'));
    // Ended, so a read that didn't stop shows the init rather than hanging.
    fake.end();
    await expect(drain(handle)).resolves.toEqual([]);
  });

  describe('the running cost and tokens', () => {
    const result = {
      type: 'result', subtype: 'success', is_error: false, result: 'done', duration_ms: 1, num_turns: 1,
      total_cost_usd: 7, modelUsage: { 'claude-opus-4-8': { inputTokens: 700, outputTokens: 70 } },
    };
    const prior = { priorCostUsd: 5, priorTokens: { input: 500, output: 50 } };

    it('count on from where a resumed conversation had reached', async () => {
      const { handle, fake } = await start({ resumeSessionId: 's1', ...prior });
      fake.send(result);
      fake.end();
      expect((await drain(handle))[0]).toMatchObject({
        totalCostUsd: 2, sessionCostUsd: 7,
        turnTokens: { input: 200, output: 20 }, sessionTokens: { input: 700, output: 70 },
      });
    });

    it("start from nothing in a new conversation, whatever an earlier one reached", async () => {
      const { handle, fake } = await start(prior);
      fake.send(result);
      fake.end();
      expect((await drain(handle))[0]).toMatchObject({
        totalCostUsd: 7, sessionCostUsd: 7,
        turnTokens: { input: 700, output: 70 }, sessionTokens: { input: 700, output: 70 },
      });
    });

    it('split a resumed turn by model from the totals each had reached', async () => {
      const both = { ...result, modelUsage: { 'claude-opus-4-8': { inputTokens: 700, outputTokens: 70 }, 'claude-haiku-4-5': { inputTokens: 100, outputTokens: 10 } } };
      const { handle, fake } = await start({
        resumeSessionId: 's1', priorCostUsd: 5, priorTokens: { input: 500, output: 50 },
        priorModels: { 'claude-opus-4-8': { input: 500, output: 50, costUsd: 5 } },
      });
      fake.send(both);
      fake.end();
      // 300 in this turn: Opus's 200 more and Haiku's 100, new since.
      expect((await drain(handle))[0]).toMatchObject({
        turnTokens: { input: 300, output: 30 },
        models: [{ model: 'claude-opus-4-8', input: 200, output: 20 }, { model: 'claude-haiku-4-5', input: 100, output: 10 }],
      });
    });

    it('asks for plan usage without reading every transcript of the week', async () => {
      const fake = fakeQuery();
      const ask = vi.fn(async () => ({ subscription_type: 'max', rate_limits_available: true, rate_limits: { five_hour: { utilization: 40, resets_at: null } }, behaviors: null }));
      query.mockImplementationOnce(() => Object.assign(fake.q, { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: ask }));
      const handle = await adapter().start(config());
      expect(await handle.getUsage!()).toMatchObject({ available: true, plan: 'max', windows: [{ id: 'five_hour', utilization: 0.4 }] });
      expect(ask.mock.calls).toEqual([[{ skipBehaviors: true }]]);
      fake.end();
    });

    describe('from the totals Claude Code says it resumed from', () => {
      const ASK = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET';
      const usage = (input: number, output: number, costUSD: number) => ({
        session: { total_cost_usd: costUSD, model_usage: input ? { 'claude-opus-4-8': { inputTokens: input, outputTokens: output, costUSD } } : {} },
      });
      const priorModels = { 'claude-opus-4-8': { input: 500, output: 50, costUsd: 5 } };
      const totals = (input: number, output: number, costUSD: number, extra = {}) => ({
        ...result, total_cost_usd: costUSD, modelUsage: { 'claude-opus-4-8': { inputTokens: input, outputTokens: output, costUSD } }, ...extra,
      });

      async function resume(answer: () => Promise<unknown>, extra: Partial<AdapterConfig> = {}) {
        const fake = fakeQuery();
        const ask = vi.fn(answer);
        query.mockImplementationOnce(() => Object.assign(fake.q, { [ASK]: ask }));
        const handle = await adapter().start(config({ resumeSessionId: 's1', ...prior, priorModels, ...extra }));
        const { prompt, options } = query.mock.calls.at(-1)![0];
        return { handle, fake, ask, prompt, options };
      }
      const turn = (costUsd: number, input: number, output: number) => ({
        totalCostUsd: costUsd, turnTokens: { input, output }, models: [{ model: 'claude-opus-4-8', input, output, costUsd }],
      });

      it('none, after a kill: the whole turn counts', async () => {
        const { handle, fake, ask, prompt } = await resume(() => Promise.resolve(usage(0, 0, 0)));
        handle.sendMessage({ text: 'go' });
        await prompt[Symbol.asyncIterator]().next();
        // Asked without reading every transcript of the week.
        expect(ask.mock.calls).toEqual([[{ skipBehaviors: true }]]);
        fake.send(totals(300, 30, 3));
        fake.end();
        expect((await drain(handle))[0]).toMatchObject({ ...turn(3, 300, 30), sessionCostUsd: 3, sessionTokens: { input: 300, output: 30 } });
      });

      it('an older total, or in a fork one from before the rewind: only the turn counts', async () => {
        for (const [input, output, costUsd, resumeAtUuid] of [[200, 20, 2, null], [900, 90, 9, 'u1']] as const) {
          const { handle, fake, prompt } = await resume(() => Promise.resolve(usage(input, output, costUsd)), { resumeAtUuid });
          handle.sendMessage({ text: 'go' });
          await prompt[Symbol.asyncIterator]().next();
          fake.send(totals(input + 100, output + 10, costUsd + 1));
          fake.end();
          expect((await drain(handle))[0]).toMatchObject(turn(1, 100, 10));
        }
      });

      it('waits for them before the first message goes, and no longer than its limit', async () => {
        vi.useFakeTimers();
        try {
          const { handle, prompt } = await resume(() => new Promise(() => {}));
          handle.sendMessage({ text: 'go' });
          let sent = false;
          const first = prompt[Symbol.asyncIterator]().next().then(() => { sent = true; });
          await vi.advanceTimersByTimeAsync(14_000);
          expect(sent).toBe(false);
          await vi.advanceTimersByTimeAsync(1_000);
          await first;
        } finally {
          vi.useRealTimers();
        }
      });

      it('unknown: counts nothing, cost and tokens alike, then counts on', async () => {
        vi.useFakeTimers();
        try {
          let answer!: (value: unknown) => void;
          const { handle, fake } = await resume(() => new Promise((resolve) => { answer = resolve; }));
          await vi.advanceTimersByTimeAsync(15_000);
          fake.send({ type: 'assistant', message: { content: [] }, uuid: 'a1' });
          // Too late: this may hold some of the turn.
          fake.send(totals(700, 70, 7));
          fake.send(totals(800, 80, 8));
          fake.end();
          const events = handle.events[Symbol.asyncIterator]();
          const first = await events.next();
          answer(usage(600, 60, 6));
          expect(first.value).toMatchObject({ ...turn(0, 0, 0), sessionCostUsd: 7 });
          expect((await events.next()).value).toMatchObject(turn(1, 100, 10));
          expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('counts as $0'));
        } finally {
          vi.useRealTimers();
        }
      });

      it('not told by the CLI: counts on from the history where it can, and nothing where it can\'t', async () => {
        const refuse = () => Promise.reject(new Error('Unsupported control request'));
        const cases: [Partial<AdapterConfig>, object, object][] = [
          [{}, totals(700, 70, 7), turn(2, 200, 20)],
          // Below where it was, in cost or in tokens alone.
          [{}, totals(300, 30, 3), turn(0, 0, 0)],
          [{}, totals(300, 90, 7), turn(0, 0, 0)],
          // A fork, and a history from before tokens were saved.
          [{ resumeAtUuid: 'u1' }, totals(700, 70, 7), turn(0, 0, 0)],
          [{ priorTokens: null, priorModels: null }, totals(700, 70, 7), turn(0, 0, 0)],
          // A stopped turn is an error to Claude Code, with real totals.
          [{ resumeAtUuid: 'u1' }, totals(700, 70, 7, { is_error: true }), turn(0, 0, 0)],
        ];
        for (const [extra, message, expected] of cases) {
          const { handle, fake, prompt } = await resume(refuse, extra);
          handle.sendMessage({ text: 'go' });
          await prompt[Symbol.asyncIterator]().next();
          fake.send(message);
          fake.end();
          expect((await drain(handle))[0]).toMatchObject(expected);
        }
      });

      it('says what the agent used since its last result, once', async () => {
        let now = usage(0, 0, 0);
        const { handle, fake, prompt, options } = await resume(() => Promise.resolve(now));
        expect(handle.unreportedUsage!()).toBeNull(); // not asked anything yet
        const proc = new HostedProcess('the agent');
        proc.connect(() => {});
        hosted.spawnProcess.mockReturnValueOnce(proc);
        options.spawnClaudeCodeProcess({ command: 'claude', args: [], env: {} });
        proc.receive({ type: 'spawned', id: 1, pid: 4242, launchMs: 5 });
        handle.sendMessage({ text: 'go' });
        await prompt[Symbol.asyncIterator]().next();
        fake.send(totals(300, 30, 3));
        const events = handle.events[Symbol.asyncIterator]();
        await events.next();
        now = usage(700, 70, 7);
        expect(await handle.unreportedUsage!()).toMatchObject({ ...turn(4, 400, 40), sessionCostUsd: 7 });
        expect(await handle.unreportedUsage!()).toMatchObject({ totalCostUsd: 0, turnTokens: { input: 0, output: 0 } });
        proc.receive({ type: 'exit', id: 1, code: 0, signal: null });
        expect(handle.unreportedUsage!()).toBeNull();
      });
    });
  });
});

describe('ClaudeCodeAdapter.start(): tool calls', () => {
  const call = { toolUseID: 'tu1', decisionReason: 'Bash wants to run', suggestions: [{ type: 'addRules' }] };

  it('refuses a tool the thread may not use, without asking', async () => {
    const { options, config: started } = await start({ allowedTools: new Set(['Read']) });
    expect(await options.canUseTool('Bash', { command: 'ls' }, call)).toMatchObject({ behavior: 'deny' });
    expect(started.onPermissionRequest).not.toHaveBeenCalled();
  });

  it('holds the command Monitor leaves running to the shell rules, in either shell', async () => {
    const onPermissionRequest = vi.fn(() => Promise.resolve<PermissionResponse>({ behavior: 'deny', message: 'no' }));
    const { options } = await start({
      toolDenyRules: [{ pattern: 'shell(curl *)' }, { pattern: 'shell(Remove-Item *)' }],
      toolAllowRules: [{ pattern: 'shell(npm run *)' }],
      onPermissionRequest,
    });
    const monitor = (command: string) => options.canUseTool('Monitor', { description: 'Watch the build', command, timeout_ms: 1000 }, call);
    expect(await monitor('curl example.com')).toMatchObject({ behavior: 'deny' });
    expect(await monitor('del build')).toMatchObject({ behavior: 'deny' });
    expect(await monitor('npm run watch')).toMatchObject({ behavior: 'allow' });
    expect(onPermissionRequest).not.toHaveBeenCalled();
    await monitor('tail -f build.log');
    expect(onPermissionRequest).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'Monitor', toolCategory: 'bash' }), undefined);
  });

  it('allows one the user always allows, without asking, its input as it was', async () => {
    const onPermissionRequest = vi.fn();
    const { options } = await start({ alwaysAllowedTools: new Set(['Bash']), onPermissionRequest });
    expect(await options.canUseTool('Bash', { command: 'ls' }, call)).toEqual({ behavior: 'allow', updatedInput: { command: 'ls' } });
    expect(onPermissionRequest).not.toHaveBeenCalled();
  });

  it('asks the thread otherwise, and hands back an Always allow', async () => {
    const onPermissionRequest = vi.fn(() => Promise.resolve<PermissionResponse>({
      behavior: 'allow', updatedInput: { command: 'npm test' }, updatedPermissions: call.suggestions,
    }));
    const { options } = await start({ onPermissionRequest });
    // Aborts when Claude stops waiting, as when a subagent is stopped.
    const { signal } = new AbortController();
    const answer = await options.canUseTool('Bash', { command: 'npm test' }, { ...call, signal });
    expect(onPermissionRequest).toHaveBeenCalledWith(expect.objectContaining({
      requestId: '', toolName: 'Bash', toolUseId: 'tu1', toolInput: { command: 'npm test' },
      decisionReason: 'Bash wants to run', suggestions: call.suggestions, isPlanExecution: false, planText: undefined,
    }), signal);
    expect(answer).toEqual({ behavior: 'allow', updatedInput: { command: 'npm test' }, updatedPermissions: call.suggestions });
  });

  describe('in Edit and Read-safe', () => {
    const { decisionReason: _none, ...plain } = call;
    const write = (file_path: string) => ['Write', { file_path, content: 'x' }] as const;
    const extra = { additionalDirectories: [path.resolve('/extra')] };

    it.each(['acceptEdits', 'readSafe'] as const)('%s applies edits in the worktree and the extra folders, and asks about commands', async (permissionMode) => {
      const onPermissionRequest = vi.fn(() => Promise.resolve<PermissionResponse>({ behavior: 'deny', message: 'no' }));
      const { options } = await start({ permissionMode, onPermissionRequest, ...extra });
      const decide = async ([name, input]: readonly [string, Record<string, unknown>], why = {}) =>
        ((await options.canUseTool(name, input, { ...plain, ...why })) as PermissionResponse).behavior;
      expect(await decide(write('/repo/wt/src/a.ts'))).toBe('allow');
      expect(await decide(write('/extra/a.ts'))).toBe('allow');
      expect(await decide(['NotebookEdit', { notebook_path: '/repo/wt/a.ipynb', new_source: 'x' }])).toBe('allow');
      expect(onPermissionRequest).not.toHaveBeenCalled();
      expect(await decide(['Bash', { command: 'rm -rf src' }])).toBe('deny');
      expect(await decide(write('/elsewhere/a.ts'), { decisionReasonType: 'workingDir' })).toBe('deny');
      // Claude Code's own reasons to ask: a file it guards, the project's
      // ask rule (alone, or with the tool's own reason), Plan mode.
      expect(await decide(write('/repo/wt/.bashrc'), { decisionReasonType: 'safetyCheck' })).toBe('deny');
      expect(await decide(write('/repo/wt/a.ts'), { decisionReasonType: 'rule' })).toBe('deny');
      expect(await decide(write('/repo/wt/a.ts'), { matchedAskRule: { source: 'projectSettings', toolName: 'Edit' } })).toBe('deny');
      expect(await decide(write('/repo/wt/a.ts'), { decisionReasonType: 'mode' })).toBe('deny');
      expect(onPermissionRequest).toHaveBeenCalledTimes(6);
    });

    it("applies edits in folders only Claude Code knows of, but the agents' settings there", async () => {
      const onPermissionRequest = vi.fn(() => Promise.resolve<PermissionResponse>({ behavior: 'deny', message: 'no' }));
      const { options } = await start({ permissionMode: 'readSafe', sandbox: { filesystem: { allowWrite: ['/repo/wt'] } }, onPermissionRequest });
      const copy = '/repo/main/.claude/worktrees/agent-1';
      for (const file of [`${copy}/src/a.ts`, '/notes/n.txt']) {
        expect(await options.canUseTool(...write(file), plain), file).toMatchObject({ behavior: 'allow' });
      }
      expect(onPermissionRequest).not.toHaveBeenCalled();
      // Asked about, not refused.
      await options.canUseTool(...write(`${copy}/opencode.json`), plain);
      await options.canUseTool(...write('/elsewhere/a.ts'), { ...plain, decisionReasonType: 'workingDir' });
      expect(onPermissionRequest).toHaveBeenCalledTimes(2);
    });

    it("doesn't let an allow rule answer Plan mode, an ask rule or a hook", async () => {
      const onPermissionRequest = vi.fn(() => Promise.resolve<PermissionResponse>({ behavior: 'deny', message: 'no' }));
      const { options, handle, fake } = await start({ permissionMode: 'plan', toolAllowRules: [{ pattern: 'edit(src/**)' }], onPermissionRequest });
      const decide = async (why = {}) =>
        ((await options.canUseTool(...write(path.resolve('/repo/wt/src/.claude/a.md')), { ...plain, ...why })) as PermissionResponse).behavior;
      // Plan mode, where Claude Code gives a file it guards as its reason.
      expect(await decide({ decisionReasonType: 'safetyCheck' })).toBe('deny');
      await handle.setPermissionMode!('acceptEdits');
      for (const type of ['mode', 'rule', 'hook']) expect(await decide({ decisionReasonType: type }), type).toBe('deny');
      expect(await decide({ matchedAskRule: { source: 'userSettings', toolName: 'Edit' } })).toBe('deny');
      expect(await decide({ decisionReasonType: 'safetyCheck' })).toBe('allow');
      // Plan mode the agent went into by itself.
      fake.send({ type: 'system', subtype: 'status', permissionMode: 'plan', session_id: 's1' });
      await handle.events[Symbol.asyncIterator]().next();
      expect(await decide({ decisionReasonType: 'safetyCheck' })).toBe('deny');
    });

    it('follows a mode changed while it runs', async () => {
      const { options, handle } = await start();
      expect(await options.canUseTool(...write('/repo/wt/a.ts'), plain)).toMatchObject({ behavior: 'deny' });
      await handle.setPermissionMode!('acceptEdits');
      expect(await options.canUseTool(...write('/repo/wt/a.ts'), plain)).toMatchObject({ behavior: 'allow' });
      await handle.setPermissionMode!('default');
      expect(await options.canUseTool(...write('/repo/wt/a.ts'), plain)).toMatchObject({ behavior: 'deny' });
    });
  });

  it("stays in the mode it was in when Claude Code doesn't take the new one", async () => {
    const { options, handle, fake } = await start();
    fake.q.setPermissionMode.mockRejectedValueOnce(new Error('no'));
    await expect(handle.setPermissionMode!('acceptEdits')).rejects.toThrow('no');
    expect(await options.canUseTool('Write', { file_path: '/repo/wt/a.ts', content: 'x' }, { toolUseID: 'tu1' })).toMatchObject({ behavior: 'deny' });
  });

  it('says when an ask rule or a hook wants the prompt, so Read-safe asks', async () => {
    const onPermissionRequest = vi.fn((_request: PermissionRequest) => Promise.resolve<PermissionResponse>({ behavior: 'deny', message: 'no' }));
    const { options } = await start({ onPermissionRequest });
    for (const why of [{ decisionReasonType: 'rule' }, { decisionReasonType: 'hook' }, { matchedAskRule: { source: 'userSettings', toolName: 'Bash' } }, { decisionReasonType: 'other' }, {}]) {
      await options.canUseTool('Bash', { command: 'cat .env' }, { ...call, ...why });
    }
    expect(onPermissionRequest.mock.calls.map(([request]) => request.mustAsk)).toEqual([true, true, true, false, false]);
  });

  it('allows shell commands without asking in a sandbox that says so', async () => {
    const onPermissionRequest = vi.fn();
    const { options } = await start({ sandbox: { autoAllowBashIfSandboxed: true }, onPermissionRequest });
    expect(await options.canUseTool('Bash', { command: 'npm test' }, call)).toEqual({ behavior: 'allow', updatedInput: { command: 'npm test' } });
    expect(onPermissionRequest).not.toHaveBeenCalled();
  });

  it('asks about a plan with its text', async () => {
    const onPermissionRequest = vi.fn(() => Promise.resolve<PermissionResponse>({ behavior: 'deny', message: 'Keep planning' }));
    const { options } = await start({ permissionMode: 'plan', onPermissionRequest });
    expect(await options.canUseTool('ExitPlanMode', { plan: '1. Fix it' }, call)).toEqual({ behavior: 'deny', message: 'Keep planning' });
    expect(onPermissionRequest).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'ExitPlanMode', isPlanExecution: true, planText: '1. Fix it' }), undefined);
  });
});

describe('ClaudeCodeAdapter.start(): the handle', () => {
  it('sends a message as a user turn, with the session id once it is known', async () => {
    const { handle, fake, prompt } = await start();
    const prompts = prompt[Symbol.asyncIterator]();
    handle.sendMessage({ text: 'hi' });
    expect((await prompts.next()).value).toEqual({ type: 'user', session_id: '', message: { role: 'user', content: 'hi' }, parent_tool_use_id: null });

    fake.send(init('sess-1'));
    const events = handle.events[Symbol.asyncIterator]();
    await events.next();
    handle.sendMessage({ text: 'again' });
    expect((await prompts.next()).value).toMatchObject({ session_id: 'sess-1', message: { content: 'again' } });
  });

  it('steers a message into the running turn: its uuid and priority next', async () => {
    const { handle, prompt } = await start();
    const prompts = prompt[Symbol.asyncIterator]();
    handle.steer!({ text: 'use date-fns' }, 'steer-1');
    expect((await prompts.next()).value).toEqual({
      type: 'user', uuid: 'steer-1', priority: 'next', session_id: '', message: { role: 'user', content: 'use date-fns' }, parent_tool_use_id: null,
    });
  });

  it('reports a steer read, and keeps one turn when Claude answers it after the result', async () => {
    const { handle, fake } = await start();
    fake.send(init('sess-1'));
    handle.steer!({ text: 'use date-fns' }, 'steer-1');
    // The turn ends with the steer unread, then Claude runs it.
    fake.send({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01 });
    fake.send({ type: 'assistant', message: { content: [{ type: 'text', text: 'Switching.' }] }, parent_tool_use_id: null, uuid: 'a2', user_message_uuid: 'steer-1', user_message_uuids: ['steer-1'] });
    fake.send({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.02 });
    fake.end();

    const events = await drain(handle);

    expect(events.filter((e) => e.type === 'steer_read')).toEqual([{ type: 'steer_read', uuid: 'steer-1' }]);
    expect(events.filter((e) => e.type === 'result')).toHaveLength(1);
    const read = events.findIndex((e) => e.type === 'steer_read');
    expect(events.findIndex((e) => e.type === 'assistant_text')).toBeGreaterThan(read);
  });

  it('lets a held result go 15 s after it was held, however much else arrives, and keeps the steer pending', async () => {
    vi.useFakeTimers();
    try {
      const { handle, fake } = await start();
      fake.send(init('sess-1'));
      handle.steer!({ text: 'use date-fns' }, 'steer-1');
      fake.send({ type: 'result', subtype: 'success', is_error: false });
      const events: AdapterEvent[] = [];
      const reading = (async () => { for await (const e of handle.events) events.push(e); })();

      await vi.advanceTimersByTimeAsync(STEER_HOLD_MS / 2);
      // A background subagent streaming doesn't put the deadline back.
      fake.send({ type: 'stream_event', parent_tool_use_id: 'task-1', event: { type: 'message_start' } });
      await vi.advanceTimersByTimeAsync(STEER_HOLD_MS / 2 - 1);
      expect(events.some((e) => e.type === 'result')).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(events.some((e) => e.type === 'result')).toBe(true);
      expect(events.some((e) => e.type === 'steer_dropped')).toBe(false);

      // Claude runs the steer after all: still reported as read.
      fake.send({ type: 'assistant', message: { content: [{ type: 'text', text: 'Switching.' }] }, parent_tool_use_id: null, uuid: 'a2', user_message_uuid: 'steer-1', user_message_uuids: ['steer-1'] });
      await vi.advanceTimersByTimeAsync(0);
      expect(events.filter((e) => e.type === 'steer_read')).toEqual([{ type: 'steer_read', uuid: 'steer-1' }]);

      fake.end();
      await reading;
    } finally {
      vi.useRealTimers();
    }
  });

  it('a steer the closed input could not take throws, and holds up nothing', async () => {
    const { handle, fake } = await start();
    handle.closeInput!();
    expect(() => handle.steer!({ text: 'late' }, 'steer-2')).toThrow();

    fake.send({ type: 'result', subtype: 'success', is_error: false });
    fake.end();
    expect((await drain(handle)).map((e) => e.type)).toEqual(['result']);
  });

  it('close ends the prompts and closes the query', async () => {
    const { handle, fake, prompt } = await start();
    handle.close();
    expect(fake.q.close).toHaveBeenCalledOnce();
    await expect(prompt[Symbol.asyncIterator]().next()).resolves.toMatchObject({ done: true });
  });

  it('closeInput ends the prompts and leaves the query open', async () => {
    const { handle, fake, prompt } = await start();
    handle.closeInput!();
    handle.closeInput!();
    expect(fake.q.close).not.toHaveBeenCalled();
    await expect(prompt[Symbol.asyncIterator]().next()).resolves.toMatchObject({ done: true });
  });

  it('interrupts the turn and stops a background task through the query', async () => {
    const { handle, fake } = await start();
    await handle.interrupt!();
    await handle.stopTask!('task-7');
    expect(fake.q.interrupt).toHaveBeenCalledOnce();
    expect(fake.q.stopTask).toHaveBeenCalledWith('task-7');
  });

  it('changes the model, and the mode, Read-safe as default', async () => {
    const { handle, fake } = await start();
    await handle.setModel!('claude-sonnet-4-6');
    await handle.setPermissionMode!('readSafe');
    await handle.setPermissionMode!('plan');
    expect(fake.q.setModel).toHaveBeenCalledWith('claude-sonnet-4-6');
    expect(fake.q.setPermissionMode.mock.calls).toEqual([['default'], ['plan']]);
  });

  describe('switching to a model with no Thinking control', () => {
    const SONNET_5_5: LearnedModel = {
      id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', alias: 'sonnet', effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      adaptiveThinking: true, fastMode: false, autoMode: true,
    };
    const SONNET_4_6: LearnedModel = {
      id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', effortLevels: ['low', 'medium', 'high', 'max'],
      adaptiveThinking: true, fastMode: false, autoMode: true,
    };
    const threeModels = () => new ClaudeCodeAdapter({ load: () => [OPUS_4_8, SONNET_5_5, SONNET_4_6], save: () => {} });

    it('turns thinking back on when it started off', async () => {
      const { handle, fake, options } = await start({ model: 'claude-opus-4-8', controls: { thinking: 'off' }, thinkingSummaries: true }, threeModels());
      expect(options).toMatchObject({ thinking: { type: 'disabled' } });
      await handle.setModel!('claude-sonnet-5-5');
      expect(fake.q.setModel).toHaveBeenCalledWith('claude-sonnet-5-5');
      expect(fake.q.setMaxThinkingTokens.mock.calls).toEqual([[null, 'summarized']]);
      // Lifted once: a later switch has nothing to undo.
      await handle.setModel!('claude-sonnet-4-6');
      expect(fake.q.setMaxThinkingTokens).toHaveBeenCalledTimes(1);
    });

    it('turns it back on when the Thinking control switched it off mid-thread', async () => {
      const { handle, fake } = await start({ model: 'claude-sonnet-4-6', thinkingSummaries: true }, threeModels());
      await handle.setControl!('thinking', 'off');
      await handle.setModel!('claude-sonnet-5-5');
      expect(fake.q.setMaxThinkingTokens.mock.calls).toEqual([[0, undefined], [null, 'summarized']]);
    });

    it('leaves thinking alone when it was on, or when the new model has the control', async () => {
      const on = await start({ model: 'claude-opus-4-8', controls: { thinking: 'adaptive' } }, threeModels());
      await on.handle.setModel!('claude-sonnet-5-5');
      expect(on.fake.q.setMaxThinkingTokens).not.toHaveBeenCalled();

      // Sonnet 4.6 can turn thinking off, so its Off carries over as chosen.
      const off = await start({ model: 'claude-opus-4-8', controls: { thinking: 'off' } }, threeModels());
      await off.handle.setModel!('claude-sonnet-4-6');
      expect(off.fake.q.setMaxThinkingTokens).not.toHaveBeenCalled();
    });

    it('still counts the switch when turning thinking back on fails', async () => {
      const { handle, fake } = await start({ model: 'claude-opus-4-8', controls: { thinking: 'off' } }, threeModels());
      fake.q.setMaxThinkingTokens.mockRejectedValueOnce(new Error('Query closed'));
      await expect(handle.setModel!('claude-sonnet-5-5')).resolves.toBeUndefined();
      expect(fake.q.setModel).toHaveBeenCalledWith('claude-sonnet-5-5');
    });
  });

  it('sets thinking, effort and speed through the query, and refuses a control it lacks', async () => {
    const { handle, fake } = await start({ thinkingSummaries: true });
    // A thread starting on Default effort (none recorded) clears it first.
    expect(fake.q.applyFlagSettings.mock.calls).toEqual([[{ effortLevel: null }]]);
    fake.q.applyFlagSettings.mockClear();
    await handle.setControl!('thinking', 'low');
    await handle.setControl!('thinking', 'off');
    await handle.setControl!('effort', 'max');
    // Default hands effort back to the model's own default.
    await handle.setControl!('effort', DEFAULT_EFFORT);
    await handle.setControl!('speed', 'fast');
    await handle.setControl!('speed', 'standard');
    expect(fake.q.setMaxThinkingTokens.mock.calls).toEqual([[THINKING_LEVEL_TOKENS.low, 'summarized'], [0, undefined]]);
    expect(fake.q.applyFlagSettings.mock.calls).toEqual([[{ effortLevel: 'max' }], [{ effortLevel: null }], [{ fastMode: true }], [{ fastMode: false }]]);
    await expect(handle.setControl!('temperature', 'hot')).rejects.toThrow('Unknown control "temperature" for Claude Code');
  });

  it('counts the context with the token-count API, not an estimate', async () => {
    const { handle, fake } = await start();
    expect(await handle.getContextTokens!()).toBe(31_000);
    expect(fake.q.getContextUsage).toHaveBeenCalledWith({ detail: 'full' });
  });

  it("lists the slash commands by system_init's names, MCP prompts as the last report named them", async () => {
    const { handle, fake } = await start();
    // Rows as CLI 2.1.326 gave them before any prompt.
    fake.q.supportedCommands.mockResolvedValueOnce([
      { name: 'hello-skill', description: 'Says hello (project)', argumentHint: '' },
      { name: 'myplug:plug-skill', description: '(myplug) A plugin skill', argumentHint: '' },
      { name: 'tiny:greet (MCP)', description: 'A greeting prompt', argumentHint: '' },
      { name: 'compact', description: 'Compact', argumentHint: '', builtin: true },
      // Rows can share a name: a builtin and the user's own.
      { name: 'review', description: 'Review', argumentHint: '', builtin: true },
      { name: 'review', description: 'My review (project)', argumentHint: '' },
    ]);
    expect(await handle.listSlashCommands!(['old-skill', 'compact', 'mcp__tiny__greet'])).toEqual([
      'hello-skill', 'myplug:plug-skill', 'compact', 'review', 'mcp__tiny__greet',
    ]);
  });
});

describe('ClaudeCodeAdapter.prepareText(): an agent started before its message', () => {
  /** A stand-in for the SDK's startup(): the warm handle and its query. */
  function warmStart() {
    const fake = fakeQuery();
    let ready!: () => void;
    const handle = { query: vi.fn((_prompt: unknown) => fake.q), close: vi.fn() };
    const startup = vi.fn((_params: { options: Options }) => new Promise((resolve) => { ready = () => resolve(handle); }));
    setSdkForTests({ query, startup } as never);
    // startup() runs once the SDK has loaded, a tick after prepareText.
    const start = async () => {
      await vi.waitFor(() => expect(startup).toHaveBeenCalled());
      ready();
    };
    return { fake, handle, startup, ready: start };
  }

  it('starts the CLI with the system prompt and model now, and sends the message to it later', async () => {
    const warm = warmStart();
    const prepared = adapter().prepareText('You compact memory.', { cwd: '/repo', model: 'claude-haiku-4-5' });
    await vi.waitFor(() => expect(warm.startup).toHaveBeenCalledTimes(1));
    const { options } = warm.startup.mock.calls[0][0];
    expect(options).toMatchObject({ cwd: '/repo', systemPrompt: 'You compact memory.', model: 'claude-haiku-4-5', maxTurns: 1, tools: [] });
    expect(warm.handle.query).not.toHaveBeenCalled();

    const onStarted = vi.fn();
    const onModel = vi.fn();
    const reply = prepared.send('the files', { onStarted, onModel });
    await warm.ready();
    await vi.waitFor(() => expect(warm.handle.query).toHaveBeenCalledTimes(1));
    expect(onStarted).toHaveBeenCalledTimes(1);
    warm.fake.send(init('s1'));
    warm.fake.send({ type: 'assistant', message: { content: [{ type: 'text', text: '{"files":[]}' }] }, parent_tool_use_id: null });
    warm.fake.end();

    await expect(reply).resolves.toBe('{"files":[]}');
    expect(onModel).toHaveBeenCalledWith('claude-opus-4-8');
    const sent: unknown[] = [];
    for await (const m of warm.handle.query.mock.calls[0][0] as AsyncIterable<unknown>) sent.push(m);
    expect(sent).toEqual([expect.objectContaining({ type: 'user', message: { role: 'user', content: 'the files' } })]);
  });

  it('asks a brief request for no thinking or the lowest effort, and no caching, so a short answer stays short', async () => {
    const HAIKU_4_5: LearnedModel = { id: 'claude-haiku-4-5', label: 'Haiku 4.5', alias: 'haiku', effortLevels: [], adaptiveThinking: false, fastMode: false, autoMode: false };
    const warm = warmStart();
    const on = new ClaudeCodeAdapter({ load: () => [OPUS_4_8, HAIKU_4_5], save: () => {} });
    const prepared = on.prepareText('You sum up threads.', { cwd: '/repo', model: 'claude-haiku-4-5', brief: true, instructionFiles: false });
    await vi.waitFor(() => expect(warm.startup).toHaveBeenCalledTimes(1));
    const { options } = warm.startup.mock.calls[0][0];
    expect(options).toMatchObject({ thinking: { type: 'disabled' } });
    expect(options.effort).toBeUndefined();
    // Every settings source loads; only the CLAUDE.md files are left out.
    expect(options.settingSources).toBeUndefined();
    // The rest of the environment is still passed on.
    expect(options.env).toMatchObject({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_PROMPT_CACHING: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', PATH: process.env.PATH });
    prepared.close();
    await warm.ready();

    // A model with effort levels gets the lowest, and keeps its thinking.
    const again = warmStart();
    const opus = on.prepareText('sys', { model: 'claude-opus-4-8', brief: true });
    await vi.waitFor(() => expect(again.startup).toHaveBeenCalledTimes(1));
    expect(again.startup.mock.calls[0][0].options).toMatchObject({ effort: 'low' });
    expect(again.startup.mock.calls[0][0].options.thinking).toBeUndefined();
    // Its instruction files load: a branch name follows the project's rules.
    expect(again.startup.mock.calls[0][0].options.env).not.toHaveProperty('CLAUDE_CODE_DISABLE_CLAUDE_MDS');
    opus.close();
    await again.ready();
  });

  it("leaves a request that isn't brief (memory compaction) on the model's own reasoning", async () => {
    const warm = warmStart();
    const on = new ClaudeCodeAdapter({ load: () => [OPUS_4_8], save: () => {} });
    const prepared = on.prepareText('You merge memory files.', { model: 'claude-opus-4-8' });
    await vi.waitFor(() => expect(warm.startup).toHaveBeenCalledTimes(1));
    const { options } = warm.startup.mock.calls[0][0];
    expect(options.effort).toBeUndefined();
    expect(options.thinking).toBeUndefined();
    expect(options.env).toMatchObject({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_PROMPT_CACHE_TTL: '5m' });
    expect(options.env).not.toHaveProperty('DISABLE_PROMPT_CACHING');
    prepared.close();
    await warm.ready();
  });

  it('ends the CLI unused when closed, and refuses a second send', async () => {
    const warm = warmStart();
    const prepared = adapter().prepareText('sys');
    prepared.close();
    await warm.ready();
    await vi.waitFor(() => expect(warm.handle.close).toHaveBeenCalledTimes(1));
    await expect(prepared.send('late')).rejects.toThrow('already sent or closed');
    expect(warm.handle.query).not.toHaveBeenCalled();
  });

  it('sends nothing when aborted while the CLI starts', async () => {
    const warm = warmStart();
    const prepared = adapter().prepareText('sys');
    const abort = new AbortController();
    const reply = prepared.send('msg', { abortSignal: abort.signal });
    abort.abort();
    await warm.ready();
    await expect(reply).rejects.toThrow('Aborted');
    expect(warm.handle.query).not.toHaveBeenCalled();
    expect(warm.handle.close).toHaveBeenCalled();
    expect((warm.startup.mock.calls[0][0].options.abortController as AbortController).signal.aborted).toBe(true);
  });
});

describe('editDenyRule', () => {
  it('writes a folder as a rule from the filesystem root, Windows paths in POSIX form', () => {
    expect(editDenyRule('C:\\code\\b')).toBe('Edit(//c/code/b/**)');
    expect(editDenyRule('D:/Work/B Project/')).toBe('Edit(//d/Work/B Project/**)');
    expect(editDenyRule('/home/me/b')).toBe('Edit(//home/me/b/**)');
  });

  it('makes no rule for a relative path, a root, or one with pattern characters', () => {
    expect(editDenyRule('code/b')).toBeNull();
    expect(editDenyRule('/')).toBeNull();
    expect(editDenyRule('C:\\code\\[old]')).toBeNull();
    expect(editDenyRule('/home/me/b*')).toBeNull();
  });
});

describe('refreshModels()', () => {
  const OPUS_ROW = { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Best' };

  it('reads the model list from a query that sends nothing, then closes it', async () => {
    const fake = fakeQuery();
    fake.q.supportedModels.mockResolvedValueOnce([OPUS_ROW] as never);
    query.mockImplementationOnce(() => fake.q);
    const on = adapter();

    await on.refreshModels();
    expect(on.getModels().map((m) => m.id)).toEqual(['claude-opus-5-5']);
    const { prompt, options } = query.mock.calls[0][0];
    expect(fake.q.close).toHaveBeenCalledOnce();
    expect(options.abortController.signal.aborted).toBe(true);
    // No message went in: the prompt ended when the query was closed.
    const sent: unknown[] = [];
    for await (const message of prompt) sent.push(message);
    expect(sent).toEqual([]);
  });

  it('reads once a run, so a thread started later does not ask again', async () => {
    const fake = fakeQuery();
    fake.q.supportedModels.mockResolvedValueOnce([OPUS_ROW] as never);
    query.mockImplementationOnce(() => fake.q);
    const on = adapter();
    await on.refreshModels();
    await on.refreshModels();
    expect(query).toHaveBeenCalledOnce();
    expect((await start({}, on)).fake.q.supportedModels).not.toHaveBeenCalled();
  });

  it('tries again when the CLI could not answer', async () => {
    const failed = fakeQuery();
    failed.q.supportedModels.mockRejectedValueOnce(new Error('spawn ENOENT'));
    query.mockImplementationOnce(() => failed.q);
    const on = adapter();
    await on.refreshModels();
    expect(on.getModels()).toEqual([]);
    expect(failed.q.close).toHaveBeenCalledOnce();

    const again = fakeQuery();
    again.q.supportedModels.mockResolvedValueOnce([OPUS_ROW] as never);
    query.mockImplementationOnce(() => again.q);
    await on.refreshModels();
    expect(on.getModels().map((m) => m.id)).toEqual(['claude-opus-5-5']);
  });

  it("has a thread started during the read ask its own query when the read fails", async () => {
    let fail!: (err: Error) => void;
    const launch = fakeQuery();
    launch.q.supportedModels.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }) as never);
    query.mockImplementationOnce(() => launch.q);
    const on = adapter();
    const read = on.refreshModels();
    await vi.waitFor(() => expect(launch.q.supportedModels).toHaveBeenCalled());

    const thread = fakeQuery();
    thread.q.supportedModels.mockResolvedValueOnce([OPUS_ROW] as never);
    query.mockImplementationOnce(() => thread.q);
    await on.start(config());
    // The launch read is still going: the thread waits on it.
    expect(thread.q.supportedModels).not.toHaveBeenCalled();

    fail(new Error('spawn ENOENT'));
    await read;
    await vi.waitFor(() => expect(on.getModels().map((m) => m.id)).toEqual(['claude-opus-5-5']));
    expect(thread.q.supportedModels).toHaveBeenCalledOnce();
  });

  it('gives up on a CLI that never answers', async () => {
    vi.useFakeTimers();
    try {
      const silent = fakeQuery();
      silent.q.supportedModels.mockReturnValueOnce(new Promise(() => {}) as never);
      query.mockImplementationOnce(() => silent.q);
      const on = adapter();
      const done = on.refreshModels();
      await vi.waitFor(() => expect(silent.q.supportedModels).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(30_000);
      await done;
      expect(silent.q.close).toHaveBeenCalledOnce();
      expect(on.getModels()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
