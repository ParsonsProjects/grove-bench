import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AcpAdapter, CHOICE_WAIT_MS, CHOICES_TIMEOUT_MS, EXIT_OUTPUT_MS, LATE_QUIET_MS, LATE_TOOL_QUIET_MS, onAgentEnd, VERSION_RETRY_MS, type AcpAgentDefinition } from './acp-adapter.js';
import { isRunning } from '../../__mocks__/process-trees.js';
import { ACP_PRESETS } from './presets.js';
import { geminiPromptFile } from './gemini.js';
import { HostedProcess } from '../../process-host-spawn.js';
import { startGroveMcpHttp } from '../grove-mcp-http.js';
import { AUDIO_INLINE_BUDGET_BYTES, AUDIO_INLINE_MAX_BYTES } from '../file-attachments.js';
import type { AdapterConfig, AdapterEvent, AgentQueryHandle, MessageFile, PermissionRequest, PermissionResponse, UserMessage } from '../types.js';

vi.mock('../../logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));
const savedKeys = vi.hoisted(() => new Map<string, string>());
const keyChecks = vi.hoisted((): Array<[string, boolean | null]> => []);
// The real server, which a test can hold up.
vi.mock('../grove-mcp-http.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../grove-mcp-http.js')>();
  return { ...actual, startGroveMcpHttp: vi.fn(actual.startGroveMcpHttp) };
});
vi.mock('../../credentials.js', () => ({
  getApiKey: (id: string) => savedKeys.get(id) ?? null,
  noteKeyCheck: (id: string, accepted: boolean | null) => { keyChecks.push([id, accepted]); },
  openSecret: (stored: string) => (stored.startsWith('enc:') ? stored.slice(4) : null),
}));
/** The real call, which a test can count or make fail. */
const agentHost = vi.hoisted((): { run: typeof import('../../process-host-run.js').runInAgentHost } => ({ run: () => { throw new Error('not set'); } }));
vi.mock('../../process-host-run.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../process-host-run.js')>();
  agentHost.run = actual.runInAgentHost;
  return { ...actual, runInAgentHost: (...args: Parameters<typeof actual.runInAgentHost>) => agentHost.run(...args) };
});
/** Stands in for the look in the registry for folders added to PATH. */
const refreshPath = vi.hoisted(() => vi.fn(() => Promise.resolve(false)));
vi.mock('../../windows-path.js', () => ({
  findInstalled: async (look: () => Promise<unknown>, missing: boolean) => await look() || (missing && await refreshPath() ? look() : null),
}));
const catalog = new Map<string, unknown[]>();
const signIn = new Map<string, { signedIn: boolean; message?: string; checkedAt: number }>();
vi.mock('../../app-state.js', () => ({
  loadModelCatalog: (id: string) => catalog.get(id) ?? null,
  saveModelCatalog: (id: string, models: unknown[]) => { catalog.set(id, models); },
  loadAgentSignIn: (id: string) => signIn.get(id) ?? null,
  saveAgentSignIn: (id: string, record: { signedIn: boolean; message?: string; checkedAt: number }) => { signIn.set(id, record); },
}));

const registry = new Map<string, unknown>();
const models = new Map<string, { context?: number }>();
vi.mock('../../catalogs.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../catalogs.js')>();
  return {
    ...actual,
    catalogs: {
      registryAgent: (id?: string) => (id ? registry.get(id) ?? null : null),
      model: (id: string, provider?: string) => models.get(`${provider ?? ''}:${id}`) ?? null,
      onChange: () => () => {},
    },
  };
});

/** For tests that start several real processes, or one that doesn't exist:
 *  on Windows a missing program goes through cmd.exe and where.exe, which
 *  on CI runners can take longer than the 5 s default. */
const SPAWNS_TIMEOUT_MS = 20_000;

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-acp-agent.test-fixture.mjs');

function def(scenario = 'default'): AcpAgentDefinition {
  return {
    id: 'fake-acp',
    displayName: 'Fake Agent',
    command: process.execPath,
    args: [FIXTURE],
    env: { FAKE_ACP_SCENARIO: scenario },
    cliSignIn: { accountLabel: 'Fake account', cliName: 'Fake CLI', command: 'fake', setupUrl: 'https://example.com' },
  };
}

let cwd: string;
beforeEach(() => {
  catalog.clear();
  signIn.clear();
  registry.clear();
  models.clear();
  savedKeys.clear();
  keyChecks.length = 0;
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-test-'));
});

function config(overrides: Partial<AdapterConfig> = {}): AdapterConfig {
  return {
    cwd,
    permissionMode: 'default',
    onPermissionRequest: async () => ({ behavior: 'allow', updatedInput: {} }),
    toolAllowRules: [],
    toolDenyRules: [],
    alwaysAllowedTools: new Set(),
    ...overrides,
  };
}

/** A project's memory with nothing in it. */
const memoryOperations = () => ({ list: () => [], read: () => null, write: () => {}, delete: () => false, search: async () => ({ words: [], hits: [], total: 0 }) });

/** Read events until one of `type` arrives (inclusive). */
async function until(handle: AgentQueryHandle, type: AdapterEvent['type'], seen: AdapterEvent[] = []): Promise<AdapterEvent[]> {
  const it = handle.events[Symbol.asyncIterator]();
  for (;;) {
    const next = await it.next();
    if (next.done) throw new Error(`events ended before ${type}; saw ${seen.map((e) => e.type).join(', ')}`);
    seen.push(next.value);
    if (next.value.type === type) return seen;
  }
}

describe('AcpAdapter', () => {
  it('lists the skills in its folders, or the shared .agents/skills, while Grove still manages none', async () => {
    fs.mkdirSync(path.join(cwd, '.agents', 'skills', 'triage'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.agents', 'skills', 'triage', 'SKILL.md'), '---\nname: triage\ndescription: Sort new issues\n---\n');
    fs.mkdirSync(path.join(cwd, '.gemini', 'skills', 'release'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.gemini', 'skills', 'release', 'SKILL.md'), '---\nname: release\ndescription: Cut a release\n---\n');

    const custom = new AcpAdapter(def());
    // Also reads ~/.agents/skills, which may hold skills on this machine.
    expect((await custom.listSkills(cwd)).map((s) => s.name)).toContain('triage');
    expect(custom.capabilities.skills).toBe(false);

    const gemini = new AcpAdapter({ ...def(), skillDirs: { project: ['.gemini/skills', '.agents/skills'], user: [] } });
    expect((await gemini.listSkills(cwd)).map((s) => s.name)).toEqual(['release', 'triage']);
  });

  it('adds a skill to the shared folder, which it reads, with no link', async () => {
    const gemini = new AcpAdapter({ ...def(), skillDirs: { project: ['.gemini/skills', '.agents/skills'], user: [] } });
    const info = await gemini.addSkill(cwd, { name: 'notes', description: 'Draft notes', instructions: 'Do it', scope: 'project' });
    expect(info.path).toBe(path.join(cwd, '.agents', 'skills', 'notes', 'SKILL.md'));
    expect(fs.existsSync(path.join(cwd, '.claude'))).toBe(false);
    expect((await gemini.listSkills(cwd)).map((s) => s.name)).toContain('notes');
  });

  it('gives each turn its share of the session\'s running cost, and its output tokens', async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config());
    await until(handle, 'system_init');

    // Until the agent reports a cost, there is none to show.
    handle.sendMessage({ text: 'hello' });
    const unpriced = (await until(handle, 'result')).at(-1);
    expect(unpriced).toMatchObject({ type: 'result', isError: false });
    expect(unpriced).not.toHaveProperty('totalCostUsd');
    expect(unpriced).not.toHaveProperty('sessionCostUsd');

    handle.sendMessage({ text: 'cost' });
    const first = await until(handle, 'result');
    handle.sendMessage({ text: 'cost' });
    const second = await until(handle, 'result');

    expect(first.at(-1)).toMatchObject({ type: 'result', totalCostUsd: 0.01, sessionCostUsd: 0.01 });
    // The whole turn goes to the session's model.
    expect((first.at(-1) as { models?: unknown }).models).toEqual([expect.objectContaining({ costUsd: 0.01 })]);
    expect((second.at(-1) as { totalCostUsd: number }).totalCostUsd).toBeCloseTo(0.01, 10);
    expect((second.at(-1) as { sessionCostUsd: number }).sessionCostUsd).toBeCloseTo(0.02, 10);
    expect(first.filter((e) => e.type === 'usage').at(-1)).toEqual({ type: 'usage', inputTokens: 900, outputTokens: 40 });
    // session/prompt's usage is the turn's own, so each result carries it as is.
    expect(first.at(-1)).toMatchObject({ turnTokens: { input: 900, output: 40 } });
    expect(second.at(-1)).toMatchObject({ turnTokens: { input: 900, output: 40 } });
    handle.close();
  });

  it('reports controls the agent changes by itself', async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config());
    await until(handle, 'system_init');

    handle.sendMessage({ text: 'self-mode' });
    const turn = await until(handle, 'result');

    const changes = turn.filter((e) => e.type === 'agent_controls');
    expect(changes).toEqual([
      { type: 'agent_controls', values: { 'acp:mode': 'yolo' } },
      { type: 'agent_controls', values: { 'acp:effort': 'high' } },
    ]);
    handle.close();
  });

  describe('/clear', () => {
    const controls = { 'acp:effort': 'high', 'acp:mode': 'yolo' };
    const state = (events: AdapterEvent[]) => JSON.parse((events.findLast((e) => e.type === 'assistant_text') as { text: string }).text) as unknown;

    it("keeps the thread's model and controls in the new session, also for a message sent right behind it", async () => {
      const handle = await new AcpAdapter(def()).start(config({ model: 'm2', controls }));
      await until(handle, 'system_init');

      handle.sendMessage({ text: '/clear' });
      handle.sendMessage({ text: 'state' });
      const cleared = await until(handle, 'result');
      const next = await until(handle, 'result');
      handle.close();

      expect(cleared.find((e) => e.type === 'system_init')).toMatchObject({ model: 'm2' });
      expect(cleared.some((e) => e.type === 'status' || e.type === 'agent_controls')).toBe(false);
      expect(state(next)).toEqual({ model: 'm2', effort: 'high', mode: 'yolo' });
    });

    it("gives Grove's instructions as they are by then", async () => {
      let rules = 'Use tabs.';
      const handle = await new AcpAdapter(def()).start(config({ appendSystemPrompt: rules, freshInstructions: () => rules }));
      await until(handle, 'system_init');
      const echoed = async () => {
        handle.sendMessage({ text: 'echo' });
        return (await until(handle, 'result')).find((e) => e.type === 'assistant_text');
      };
      expect(await echoed()).toMatchObject({ text: expect.stringContaining('Use tabs.') });
      rules = 'Use spaces.';
      expect(await echoed()).toMatchObject({ text: 'echo' });
      handle.sendMessage({ text: '/clear' });
      await until(handle, 'result');
      expect(await echoed()).toMatchObject({ text: expect.stringContaining('Use spaces.') });
      handle.close();
    });

    it('keeps what the agent switched to by itself, and what is picked while it clears', async () => {
      const handle = await new AcpAdapter(def()).start(config());
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'self-mode' });
      await until(handle, 'result');

      handle.sendMessage({ text: '/clear' });
      await new Promise((resolve) => { setImmediate(resolve); });
      const picked = handle.setModel!('m2');
      await until(handle, 'result');
      await picked;
      handle.sendMessage({ text: 'state' });
      const next = await until(handle, 'result');
      // Said again: the /clear named the model from before the pick.
      expect(next).toContainEqual({ type: 'agent_model', model: 'm2' });
      handle.close();

      expect(state(next)).toEqual({ model: 'm2', effort: 'high', mode: 'yolo' });
    });

    it('says what the agent refuses, and what it is on instead', async () => {
      const handle = await new AcpAdapter(def('stubborn')).start(config({ model: 'm2', controls }));
      await until(handle, 'system_init');

      handle.sendMessage({ text: '/clear' });
      const cleared = await until(handle, 'result');
      handle.close();

      // The thread is emptied first, so it doesn't take these with it.
      expect(cleared[0]).toEqual({ type: 'conversation_cleared' });
      const init = cleared.findIndex((e) => e.type === 'system_init');
      expect(cleared[init]).toMatchObject({ model: 'm1' });
      expect(cleared.slice(init + 1)).toEqual([
        { type: 'status', level: 'warning', message: "Fake Agent didn't take this thread's saved model (Model 2) or Agent mode (YOLO) or Effort (High), so it goes on with its own. Choose it again to retry." },
        { type: 'agent_controls', values: { 'acp:effort': 'low', 'acp:mode': 'default' } },
        expect.objectContaining({ type: 'result', isError: false }),
      ]);
    });
  });

  it('reads a mode an agent sends as text as a mode change, only from an agent that does and for a mode it has', async () => {
    const run = async (extra: Partial<AcpAgentDefinition>) => {
      const handle = await new AcpAdapter({ ...def(), ...extra }).start(config());
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'mode-text' });
      return { handle, turn: await until(handle, 'result') };
    };
    const texts = (events: AdapterEvent[]) => events.flatMap((e) => (e.type === 'assistant_text' || e.type === 'partial_text' ? [e.text] : []));

    const { handle, turn } = await run({ modeTextPrefix: '[MODE_UPDATE] ' });
    expect(turn.filter((e) => e.type === 'agent_controls')).toEqual([{ type: 'agent_controls', values: { 'acp:mode': 'yolo' } }]);
    expect(texts(turn)).toEqual(['[MODE_UPDATE] nonsense', '[MODE_UPDATE] nonsense']);
    // Between turns too, where it starts no turn of its own.
    const after = await until(handle, 'agent_controls');
    expect(after).toEqual([{ type: 'agent_controls', values: { 'acp:mode': 'default' } }]);
    handle.sendMessage({ text: 'echo' });
    expect(texts(await until(handle, 'result'))).toEqual(['echo', 'echo']);
    handle.close();

    const other = await run({});
    expect(other.turn.some((e) => e.type === 'agent_controls')).toBe(false);
    expect(texts(other.turn).join()).toContain('[MODE_UPDATE] yolo');
    other.handle.close();
  });

  it('counts cached tokens the agent reports beside its input as read, and leaves the context and cost as they are', async () => {
    const turn = async (extra: Partial<AcpAgentDefinition>) => {
      const handle = await new AcpAdapter({ ...def(), ...extra }).start(config());
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'cached-cost' });
      const events = await until(handle, 'result');
      handle.close();
      return { result: events.at(-1), usage: events.filter((e) => e.type === 'usage') };
    };
    const outside = await turn({ cacheOutsideInput: true });
    const inside = await turn({});
    expect(outside.result).toMatchObject({ turnTokens: { input: 50_500, output: 40 }, totalCostUsd: 0.01, contextWindow: 100_000 });
    expect(inside.result).toMatchObject({ turnTokens: { input: 500, output: 40 }, totalCostUsd: 0.01 });
    expect(outside.usage).toEqual(inside.usage);
    expect(outside.usage.at(-1)).toEqual({ type: 'usage', inputTokens: 50_500, outputTokens: 40 });
  });

  it('shows the cause of an error the agent only calls internal', async () => {
    const handle = await new AcpAdapter(def()).start(config());
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'fail' });
    expect((await until(handle, 'result')).at(-1)).toMatchObject({ isError: true, errors: ['Internal error: No quota left'] });
    handle.close();
  });

  it('starts a session, streams a turn and asks before an edit', async () => {
    const adapter = new AcpAdapter(def());
    const asked: PermissionRequest[] = [];
    const handle = await adapter.start(config({
      onPermissionRequest: async (req): Promise<PermissionResponse> => {
        asked.push(req);
        return { behavior: 'allow', updatedInput: {} };
      },
    }));

    const init = await until(handle, 'system_init');
    expect(init.at(-1)).toMatchObject({ type: 'system_init', sessionId: 's1', model: 'm1', slashCommands: ['compress'] });
    expect(handle.getSessionId()).toBe('s1');

    handle.sendMessage({ text: 'write a file' });
    const turn = await until(handle, 'result');

    expect(turn.find((e) => e.type === 'thinking')).toMatchObject({ thinking: 'Thinking it over' });
    expect(turn.find((e) => e.type === 'assistant_text')).toMatchObject({ text: 'Hello world', uuid: 'a1' });

    // The edit: reported, filled in by the permission request, asked about, finished.
    const use = turn.find((e) => e.type === 'assistant_tool_use' && e.toolUseId === 't1');
    expect(use).toMatchObject({ toolName: 'write_file', toolCategory: 'edit', toolView: { kind: 'edit', path: 'a.txt', summary: 'Write a.txt' } });
    const filled = turn.find((e) => e.type === 'tool_update' && e.toolUseId === 't1');
    expect(filled).toMatchObject({ toolView: { kind: 'edit', path: 'a.txt', write: 'hi' } });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ toolName: 'write_file', toolUseId: 't1', toolCategory: 'edit', toolView: { kind: 'edit', write: 'hi' } });
    expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === 't1')).toMatchObject({ isError: false, content: 'Created ' + path.join(cwd, 'a.txt') });

    // The plan is one call, finished with the turn.
    const planUse = turn.find((e) => e.type === 'assistant_tool_use' && e.toolName === 'plan');
    expect(planUse).toBeTruthy();
    const planId = (planUse as { toolUseId: string }).toolUseId;
    expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === planId)).toMatchObject({ isError: false, content: '[x] Write a.txt' });

    expect(turn.find((e) => e.type === 'usage')).toMatchObject({ inputTokens: 1200 });
    expect(turn.at(-1)).toMatchObject({ type: 'result', subtype: 'success', isError: false, contextWindow: 100000 });
    expect(await adapter.getConversationTitle('s1')).toBe('Writing a file');

    handle.close();
  });

  it('learns the agent\'s models and controls from the session', async () => {
    const adapter = new AcpAdapter(def());
    const changed = vi.fn();
    adapter.onModelsChanged(changed);
    const handle = await adapter.start(config());
    await until(handle, 'system_init');

    expect(adapter.getModels()).toEqual([{ id: 'm1', label: 'Model 1' }, { id: 'm2', label: 'Model 2' }]);
    const controls = adapter.getControls();
    expect(controls.map((c) => c.id)).toEqual(['permissionMode', 'acp:mode', 'acp:effort']);
    expect(controls[0].options.map((o) => o.value)).toEqual(['default', 'acceptEdits', 'readSafe']);
    expect(changed).toHaveBeenCalled();

    await handle.setModel!('m2');
    handle.sendMessage({ text: 'You write commit messages. go' });
    const turn = await until(handle, 'result');
    expect(turn.find((e) => e.type === 'assistant_text')).toMatchObject({ text: 'Fix the thing (ok, m2)' });
    handle.close();
  });

  it("doesn't give the last model's context size for the one picked after it", async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config({ permissionMode: 'acceptEdits' }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'write a file' });
    expect((await until(handle, 'result')).at(-1)).toMatchObject({ contextWindow: 100_000 });
    handle.sendMessage({ text: 'You write commit messages. go' });
    expect((await until(handle, 'result')).at(-1)).toMatchObject({ contextWindow: 100_000 });

    // Picked again, it is the same one.
    await handle.setModel!('m1');
    handle.sendMessage({ text: 'You write commit messages. go' });
    expect((await until(handle, 'result')).at(-1)).toMatchObject({ contextWindow: 100_000 });

    await handle.setModel!('m2');
    handle.sendMessage({ text: 'You write commit messages. go' });
    expect((await until(handle, 'result')).at(-1)).not.toHaveProperty('contextWindow');
    handle.close();
  });

  it('approves edits inside the worktree in Edit mode without asking', async () => {
    const adapter = new AcpAdapter(def());
    const onPermissionRequest = vi.fn(async (): Promise<PermissionResponse> => ({ behavior: 'deny', message: 'no' }));
    const handle = await adapter.start(config({ permissionMode: 'acceptEdits', onPermissionRequest }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'write a file' });
    const turn = await until(handle, 'result');
    expect(onPermissionRequest).not.toHaveBeenCalled();
    expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === 't1')).toMatchObject({ isError: false });
    handle.close();
  });

  it("says that its no carries no message, so that the user's is sent after it", () => {
    expect(new AcpAdapter(def()).capabilities.denyMessages).toBe(false);
  });

  it('turns down a call a deny rule names, and reports the failed tool', async () => {
    const adapter = new AcpAdapter(def());
    const onPermissionRequest = vi.fn(async (): Promise<PermissionResponse> => ({ behavior: 'allow', updatedInput: {} }));
    const handle = await adapter.start(config({ toolDenyRules: [{ pattern: 'edit(a.txt)' }], onPermissionRequest }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'write a file' });
    const turn = await until(handle, 'result');
    expect(onPermissionRequest).not.toHaveBeenCalled();
    expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === 't1')).toMatchObject({ isError: true, content: 'Rejected' });
    handle.close();
  });

  it('holds a deny rule in a project linked while it runs', async () => {
    const adapter = new AcpAdapter(def());
    const onPermissionRequest = vi.fn(async (): Promise<PermissionResponse> => ({ behavior: 'allow', updatedInput: {} }));
    const cfg = config({ toolDenyRules: [{ pattern: `edit(${path.basename(cwd)}/a.txt)` }], onPermissionRequest });
    const handle = await adapter.start(cfg);
    await until(handle, 'system_init');
    // The agent edits cwd/a.txt: in a linked project's worktree now.
    Object.assign(cfg, { cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'acp-thread-')), linkedWorktrees: [path.dirname(cwd)] });
    handle.sendMessage({ text: 'write a file' });
    const turn = await until(handle, 'result');
    expect(onPermissionRequest).not.toHaveBeenCalled();
    expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === 't1')).toMatchObject({ isError: true });
    handle.close();
  });

  it('settles an edit in another project before it asks about the edit', async () => {
    const adapter = new AcpAdapter(def());
    const onPermissionRequest = vi.fn(async (): Promise<PermissionResponse> => ({ behavior: 'allow', updatedInput: {} }));
    const beforeProjectEdit = vi.fn(async (): Promise<string | null> => 'Not there');
    // The agent edits cwd/a.txt: outside this thread's own folder.
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-thread-'));
    const cfg = config({ onPermissionRequest, beforeProjectEdit });
    const handle = await adapter.start(cfg);
    await until(handle, 'system_init');
    cfg.cwd = elsewhere;
    handle.sendMessage({ text: 'write a file' });
    const turn = await until(handle, 'result');
    expect(beforeProjectEdit).toHaveBeenCalledWith(expect.arrayContaining([path.join(cwd, 'a.txt')]), { toolUseId: 't1', tellsAgent: false });
    expect(onPermissionRequest).not.toHaveBeenCalled();
    expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === 't1')).toMatchObject({ isError: true });
    handle.close();
  });

  it('holds a call it asks about while a limit is put to the user, and turns it down on stop', async () => {
    const adapter = new AcpAdapter(def());
    const onPermissionRequest = vi.fn(async (): Promise<PermissionResponse> => ({ behavior: 'allow', updatedInput: {} }));
    let stop!: () => void;
    const beforeToolUse = vi.fn(() => new Promise<'continue' | 'stop'>((resolve) => { stop = () => resolve('stop'); }));
    const handle = await adapter.start(config({ onPermissionRequest, beforeToolUse }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'write a file' });
    await until(handle, 'assistant_tool_use');
    await vi.waitFor(() => expect(beforeToolUse).toHaveBeenCalledWith({ toolName: expect.any(String), toolUseId: 't1' }));
    stop();
    const turn = await until(handle, 'result');
    expect(onPermissionRequest).not.toHaveBeenCalled();
    expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === 't1')).toMatchObject({ isError: true });
    handle.close();
  });

  it('asks about a call once the limits let it go on', async () => {
    const adapter = new AcpAdapter(def());
    const onPermissionRequest = vi.fn(async (): Promise<PermissionResponse> => ({ behavior: 'allow', updatedInput: {} }));
    const beforeToolUse = vi.fn(async () => 'continue' as const);
    const handle = await adapter.start(config({ onPermissionRequest, beforeToolUse }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'write a file' });
    const turn = await until(handle, 'result');
    expect(beforeToolUse).toHaveBeenCalledOnce();
    expect(onPermissionRequest).toHaveBeenCalledOnce();
    expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === 't1')).toMatchObject({ isError: false });
    handle.close();
  });

  it('allows nothing more once the turn is stopped, also what the mode would allow', async () => {
    const edit = { toolCallId: 'e1', kind: 'edit', title: 'Edit', locations: [{ path: path.join(cwd, 'a.txt') }] };
    const handle = await new AcpAdapter(def()).start(config({ permissionMode: 'acceptEdits' }));
    await until(handle, 'system_init');
    const said = (events: AdapterEvent[]) => (events.find((e) => e.type === 'assistant_text') as { text: string }).text;
    handle.sendMessage({ text: `steps ${JSON.stringify([{ show: edit, wait: true, ask: edit }])}` });
    await until(handle, 'assistant_tool_use');
    const stopped = until(handle, 'result');
    await handle.interrupt!();
    expect(said(await stopped)).toBe('["cancelled"]');
    // The next turn is as before.
    handle.sendMessage({ text: `steps ${JSON.stringify([{ ask: edit }])}` });
    expect(said(await until(handle, 'result'))).toBe('["ok"]');
    handle.close();
  });

  it('asks when the agent can only take a yes for good, though a rule allows this one', async () => {
    const asked: PermissionRequest[] = [];
    const handle = await new AcpAdapter(def()).start(config({
      toolAllowRules: [{ pattern: 'shell(npm test)' }],
      onPermissionRequest: async (req) => { asked.push(req); return { behavior: 'allow', updatedInput: {} }; },
    }));
    await until(handle, 'system_init');
    const options = [{ optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }];
    const ask = { toolCallId: 'c1', kind: 'execute', title: 'Test', rawInput: { command: 'npm test' } };
    handle.sendMessage({ text: `steps ${JSON.stringify([{ ask, options }])}` });
    const events = await until(handle, 'result');
    expect(asked).toMatchObject([{ mustAsk: true, decisionReason: expect.stringContaining('no way to allow this once') }]);
    expect(events.find((e) => e.type === 'assistant_text')).toMatchObject({ text: '["always"]' });
    handle.close();
  });

  it('cancels a running turn and finishes its open tool calls', async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config());
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'wait' });
    const seen = await until(handle, 'assistant_tool_use');
    await handle.interrupt!();
    const rest = await until(handle, 'result', seen);
    expect(rest.find((e) => e.type === 'tool_result' && e.toolUseId === 'slow')).toMatchObject({ isError: true, content: 'Cancelled' });
    expect(rest.at(-1)).toMatchObject({ type: 'result', isError: false });
    handle.close();
  });

  describe('what the agent sends after its turn ended', () => {
    const texts = (events: AdapterEvent[]) => events.flatMap((e) => (e.type === 'assistant_text' ? [e.text] : []));
    async function late(prompt: string, overrides?: Partial<AdapterConfig>) {
      const handle = await new AcpAdapter(def()).start(config(overrides));
      await until(handle, 'system_init');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      handle.sendMessage({ text: prompt });
      expect(texts(await until(handle, 'result'))).toEqual(['Done']);
      return handle;
    }
    afterEach(() => { vi.useRealTimers(); });

    it('stays in the thread, in a turn that ends once the agent is quiet', async () => {
      const handle = await late('late');
      const seen = await until(handle, 'tool_result');
      await until(handle, 'partial_text', seen);
      const rest = until(handle, 'result', seen);
      await vi.advanceTimersByTimeAsync(LATE_QUIET_MS);
      const events = await rest;
      expect(texts(events)).toEqual(['By the way', 'all good']);
      expect(events.find((e) => e.type === 'tool_result')).toMatchObject({ toolUseId: 'after', isError: false });
      expect(events.at(-1)).toMatchObject({ isError: false, durationMs: 0 });
      handle.close();
    });

    it('waits longer for a call under way, but not for good', async () => {
      const handle = await late('late-tool');
      const seen = await until(handle, 'assistant_tool_use');
      let ended = false;
      const rest = until(handle, 'result', seen).then((events) => { ended = true; return events; });
      await vi.advanceTimersByTimeAsync(LATE_TOOL_QUIET_MS - LATE_QUIET_MS);
      expect(ended).toBe(false);
      await vi.advanceTimersByTimeAsync(2 * LATE_QUIET_MS);
      expect((await rest).find((e) => e.type === 'tool_result')).toMatchObject({ toolUseId: 'after', isError: true });
      handle.close();
    });

    it("doesn't count the wait for an approval as the command's silence", async () => {
      let approve: ((res: PermissionResponse) => void) | undefined;
      const handle = await late('late-ask', { onPermissionRequest: () => new Promise((resolve) => { approve = resolve; }) });
      const seen = await until(handle, 'assistant_tool_use');
      await vi.waitFor(() => expect(approve).toBeDefined());
      await vi.advanceTimersByTimeAsync(LATE_TOOL_QUIET_MS + LATE_QUIET_MS);
      approve!({ behavior: 'allow', updatedInput: {} });
      let ended = false;
      const rest = until(handle, 'result', seen).then(() => { ended = true; });
      await vi.advanceTimersByTimeAsync(LATE_TOOL_QUIET_MS - LATE_QUIET_MS);
      expect(ended).toBe(false);
      await vi.advanceTimersByTimeAsync(2 * LATE_QUIET_MS);
      await rest;
      handle.close();
    });

    it('stays out of the conversation a /clear starts', async () => {
      const handle = await late('late');
      const seen = await until(handle, 'tool_result');
      await until(handle, 'partial_text', seen);
      const before = seen.length;
      handle.sendMessage({ text: '/clear' });
      await until(handle, 'result', seen);
      await vi.advanceTimersByTimeAsync(2 * LATE_QUIET_MS);
      handle.sendMessage({ text: 'echo' });
      await until(handle, 'result', seen);
      const events = seen.slice(before);
      const cleared = events.findIndex((e) => e.type === 'system_init');
      expect(texts(events.slice(0, cleared))).toEqual(['all good']);
      expect(texts(events.slice(cleared))).not.toContain('all good');
      expect(events.filter((e) => e.type === 'result')).toHaveLength(2);
      handle.close();
    });

    it('ends at once on a stop, and joins the next prompt when one comes', async () => {
      const stopped = await late('late-tool');
      const before = await until(stopped, 'assistant_tool_use');
      await stopped.interrupt!();
      expect((await until(stopped, 'result', before)).at(-2)).toMatchObject({ type: 'tool_result', content: 'Cancelled' });
      stopped.close();
      vi.useRealTimers();

      const handle = await late('late');
      const seen = await until(handle, 'tool_result');
      await until(handle, 'partial_text', seen);
      handle.sendMessage({ text: 'echo' });
      const events = await until(handle, 'result', seen);
      expect(texts(events).slice(0, 2)).toEqual(['By the way', 'all good']);
      expect(events.filter((e) => e.type === 'result')).toHaveLength(1);
      handle.close();
    });
  });

  describe('ending the agent', () => {
    /** An agent that has started a process of its own, and both their pids. */
    function withChild(scenario = 'default') {
      const file = path.join(cwd, 'pids.json');
      const agent = { ...def(scenario), env: { FAKE_ACP_SCENARIO: scenario, FAKE_ACP_PIDS: file } };
      const pids = () => vi.waitFor(() => JSON.parse(fs.readFileSync(file, 'utf-8')) as number[], { timeout: 10_000 });
      return { adapter: new AcpAdapter(agent), pids };
    }
    const allGone = (pids: number[]) => vi.waitFor(() => expect(pids.filter(isRunning)).toEqual([]), { timeout: 10_000 });

    it('takes what it started with it, on a close, a failed start and a failed sign-in', async () => {
      for (const scenario of ['default', 'auth']) {
        const { adapter, pids } = withChild(scenario);
        const handle = await adapter.start(config());
        await until(handle, scenario === 'auth' ? 'error' : 'system_init');
        const started = await pids();
        if (scenario === 'default') handle.close();
        await allGone(started);
        fs.rmSync(path.join(cwd, 'pids.json'));
      }
      const { adapter, pids } = withChild('mute');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const handle = await adapter.start(config());
        const failed = until(handle, 'error');
        // It has started for real before its time is up.
        while (!fs.existsSync(path.join(cwd, 'pids.json'))) await new Promise((resolve) => { setImmediate(resolve); });
        await vi.advanceTimersByTimeAsync(60_000);
        await failed;
      } finally {
        vi.useRealTimers();
      }
      await allGone(await pids());
    }, SPAWNS_TIMEOUT_MS);

    it('takes what it started with it after a background request, and one that is aborted', async () => {
      const done = withChild();
      await done.adapter.generateText('You write commit messages', 'diff');
      await allGone(await done.pids());
      fs.rmSync(path.join(cwd, 'pids.json'));

      const { adapter, pids } = withChild();
      const prepared = adapter.prepareText('wait');
      const started = await pids();
      const abort = new AbortController();
      const sent = expect(prepared.send('', { abortSignal: abort.signal })).rejects.toThrow('Aborted');
      abort.abort();
      await sent;
      await allGone(started);
    }, SPAWNS_TIMEOUT_MS);
  });

  it("fails the interrupt of a turn that won't stop, so its agent is ended", async () => {
    const handle = await new AcpAdapter(def()).start(config());
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'stuck' });
    await until(handle, 'assistant_tool_use');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const stopped = expect(handle.interrupt!()).rejects.toThrow('Stopping the turn timed out after 10s');
      await vi.advanceTimersByTimeAsync(10_000);
      await stopped;
    } finally {
      vi.useRealTimers();
      handle.close();
    }
  });

  it('charges the first turn after a resume only for its own rise in the running cost', async () => {
    // 'null-answer': the agent answers the load with nothing.
    for (const resumeSessionId of ['old-session', 'null-answer']) {
      const adapter = new AcpAdapter(def());
      const handle = await adapter.start(config({ resumeSessionId, priorCostUsd: 0.004 }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'cost' });
      const turn = await until(handle, 'result');
      expect((turn.at(-1) as { totalCostUsd: number }).totalCostUsd, resumeSessionId).toBeCloseTo(0.006, 10);
      handle.close();
    }
  });

  it("marks where it starts afresh when the agent can't reopen the thread, so its costs and rewinds start again", async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config({ resumeSessionId: 'gone-session', priorCostUsd: 0.5 }));
    const events = await until(handle, 'system_init');
    expect(events.find((e) => e.type === 'status')).toMatchObject({ level: 'warning', newConversation: true });
    expect(events.at(-1)).not.toMatchObject({ sessionId: 'gone-session' });
    // A new conversation's first turn costs what the agent reports for it.
    handle.sendMessage({ text: 'cost' });
    const turn = await until(handle, 'result');
    expect((turn.at(-1) as { totalCostUsd: number }).totalCostUsd).toBeCloseTo(0.01, 10);
    handle.close();
  });

  describe('back to a thread it had before', () => {
    const appendSystemPrompt = 'Linked: project B.';
    /** What the agent was sent for the message, as its echo. */
    async function sent(conf: Partial<AdapterConfig>, message: UserMessage) {
      const handle = await new AcpAdapter(def()).start(config({ appendSystemPrompt, ...conf }));
      // Before it has said whether it has the session.
      handle.sendMessage(message);
      const events = await until(handle, 'result');
      handle.close();
      return (events.findLast((e) => e.type === 'assistant_text') as { text: string }).text;
    }

    it("gets the whole transcript when it can't reopen its session", async () => {
      expect(await sent({ resumeSessionId: 'gone-session' }, { text: 'since you left', handoff: { ifNew: 'echo' } })).toMatch(/\|echo$/);
      expect(await sent({ resumeSessionId: 'old-session' }, { text: 'echo', handoff: { ifNew: 'all of it' } })).toBe('echo');
    });

    it('is told the instructions again, which may have changed, only when it was away', async () => {
      const resumeSessionId = 'old-session';
      expect(await sent({ resumeSessionId, repeatInstructions: true }, { text: 'echo' })).toContain('Linked: project B.|echo');
      expect(await sent({ resumeSessionId }, { text: 'echo' })).toBe('echo');
    });

    it("isn't offered once it has said it can't reopen sessions, also after a restart", async () => {
      const adapter = new AcpAdapter(def('noload'));
      expect(adapter.reopensSessions()).toBe(true);
      const handle = await adapter.start(config());
      await until(handle, 'system_init');
      handle.close();
      expect(adapter.reopensSessions()).toBe(false);
      expect(new AcpAdapter(def('noload')).reopensSessions()).toBe(false);
      // An update that can is offered again.
      const updated = new AcpAdapter(def());
      const h = await updated.start(config());
      await until(h, 'system_init');
      h.close();
      expect(updated.reopensSessions()).toBe(true);
      expect(new AcpAdapter(def()).reopensSessions()).toBe(true);
    });
  });

  it('resumes a conversation with session/load without replaying it into the thread', async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config({ resumeSessionId: 'old-session' }));
    const events = await until(handle, 'system_init');
    expect(events.at(-1)).toMatchObject({ sessionId: 'old-session' });
    expect(events.some((e) => e.type === 'partial_text' || e.type === 'assistant_text')).toBe(false);
    handle.close();
  });

  it('serves Grove\'s tools to the agent over authenticated HTTP', async () => {
    const adapter = new AcpAdapter(def());
    const memoryOperations = { list: () => [], read: () => null, write: () => {}, delete: () => false, search: async () => ({ words: [], hits: [], total: 0 }) };
    const handle = await adapter.start(config({ memoryOperations }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'mcp' });
    const turn = await until(handle, 'result');
    const text = (turn.find((e) => e.type === 'assistant_text') as { text: string }).text;
    expect(JSON.parse(text)).toEqual([{ type: 'http', name: 'grove-memory', auth: true }]);
    handle.close();
  });

  it('closes the tool server when the thread is closed while it starts', async () => {
    const close = vi.fn(() => Promise.resolve());
    let started!: () => void;
    vi.mocked(startGroveMcpHttp).mockReturnValueOnce(new Promise((resolve) => { started = () => resolve({ endpoints: [], close }); }));
    const memoryOperations = { list: () => [], read: () => null, write: () => {}, delete: () => false, search: async () => ({ words: [], hits: [], total: 0 }) };
    vi.mocked(startGroveMcpHttp).mockClear();
    const handle = await new AcpAdapter(def()).start(config({ memoryOperations }));
    await vi.waitFor(() => expect(startGroveMcpHttp).toHaveBeenCalled(), { timeout: SPAWNS_TIMEOUT_MS });

    handle.close();
    started();

    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  }, SPAWNS_TIMEOUT_MS);

  it("serves Grove's follow-up tools beside memory", async () => {
    const adapter = new AcpAdapter(def());
    const memoryOperations = { list: () => [], read: () => null, write: () => {}, delete: () => false, search: async () => ({ words: [], hits: [], total: 0 }) };
    const followUpOperations = { add: vi.fn(), list: vi.fn(() => []), done: vi.fn() } as never;
    const handle = await adapter.start(config({ memoryOperations, followUpOperations }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'mcp' });
    const turn = await until(handle, 'result');
    const text = (turn.find((e) => e.type === 'assistant_text') as { text: string }).text;
    expect(JSON.parse(text)).toEqual([
      { type: 'http', name: 'grove-memory', auth: true },
      { type: 'http', name: 'grove-followups', auth: true },
    ]);
    handle.close();
  });

  describe('attached files', () => {
    const dir = path.join(os.tmpdir(), 'att');
    const pdf: MessageFile = { name: 'spec.pdf', mediaType: 'application/pdf', data: 'JVBE', path: path.join(dir, 'a.pdf'), size: 3 };
    const mp3: MessageFile = { name: 'memo.mp3', mediaType: 'audio/mpeg', data: 'SUQz', path: path.join(dir, 'b.mp3'), size: 3 };
    const zip: MessageFile = { name: 'logs.zip', mediaType: 'application/zip', data: 'UEsD', path: path.join(dir, 'c.zip'), size: 3 };
    const link = (f: MessageFile) => ({ type: 'resource_link', uri: pathToFileURL(f.path).href, name: f.name, mimeType: f.mediaType, size: f.size });

    /** The blocks after the text of each message, as the fake agent saw them. */
    async function sentBlocks(scenario: string, ...messages: Parameters<AgentQueryHandle['sendMessage']>[0][]): Promise<unknown[][]> {
      const handle = await new AcpAdapter(def(scenario)).start(config());
      await until(handle, 'system_init');
      const seen: unknown[][] = [];
      for (const m of messages) {
        handle.sendMessage(m);
        const turn = await until(handle, 'result');
        seen.push(JSON.parse((turn.find((e) => e.type === 'assistant_text') as { text: string }).text) as unknown[]);
      }
      handle.close();
      return seen;
    }

    it('links every file when the agent takes nothing more than the baseline', async () => {
      const [blocks] = await sentBlocks('default', { text: 'blocks', files: [pdf, mp3, zip] });
      expect(blocks).toEqual([link(pdf), link(mp3), link(zip)]);
    });

    it('sends audio inline to an agent that takes it, and still links a PDF', async () => {
      const [blocks] = await sentBlocks('media', { text: 'blocks', files: [pdf, mp3, zip] });
      expect(blocks).toEqual([link(pdf), { type: 'audio', data: 'SUQz', mimeType: 'audio/mpeg' }, link(zip)]);
    });

    it('links audio over the size cap, and past the total already in the conversation', async () => {
      const big = { ...mp3, name: 'big.mp3', size: AUDIO_INLINE_MAX_BYTES + 1 };
      const half = { ...mp3, name: 'half.mp3', size: AUDIO_INLINE_BUDGET_BYTES / 2 };
      const [first, second] = await sentBlocks('media',
        { text: 'blocks', files: [big, half, half] },
        { text: 'blocks', files: [mp3], audioInHistory: AUDIO_INLINE_BUDGET_BYTES });
      expect(first).toEqual([link(big), { type: 'audio', data: 'SUQz', mimeType: 'audio/mpeg' }, { type: 'audio', data: 'SUQz', mimeType: 'audio/mpeg' }]);
      expect(second).toEqual([link(mp3)]);
    });

    it('sends a browser alias as the listed type, and links a type that is not listed or has no data', async () => {
      const wav = { ...mp3, name: 'a.wav', mediaType: 'audio/x-wav' };
      const wma = { ...mp3, name: 'a.wma', mediaType: 'audio/x-ms-wma' };
      const noData = { ...mp3, name: 'b.mp3', data: undefined };
      const [blocks] = await sentBlocks('media', { text: 'blocks', files: [wav, wma, noData] });
      expect(blocks).toEqual([{ type: 'audio', data: 'SUQz', mimeType: 'audio/wav' }, link(wma), link(noData)]);
    });

    it('links a file by its plain path for an agent that takes one as it stands', async () => {
      const paths = [
        'C:\\Users\\Ann Lee\\q3 report.pdf', '\\\\server\\share\\q3.pdf', 'C:\\100%\\a%20b.pdf', 'C:\\notes #1.pdf', 'C:\\Users\\Zoë\\報告.pdf',
      ];
      const handle = await new AcpAdapter({ ...def(), plainFileLinks: true }).start(config());
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'blocks', files: paths.map((p) => ({ ...pdf, path: p })) });
      const turn = await until(handle, 'result');
      handle.close();
      const blocks = JSON.parse((turn.find((e) => e.type === 'assistant_text') as { text: string }).text) as { uri: string }[];
      expect(blocks.map((b) => b.uri.slice('file://'.length))).toEqual(paths);
    });

    it('links an image by its saved copy for an agent that can\'t take images', async () => {
      const shot = { data: 'iVBORw==', mediaType: 'image/png' as const, name: 'shot.png', path: path.join(dir, 'd.png') };
      const [blocks] = await sentBlocks('noimage', { text: 'blocks', images: [shot] });
      expect(blocks).toEqual([{ type: 'resource_link', uri: pathToFileURL(shot.path).href, name: 'shot.png', mimeType: 'image/png', size: 4 }]);
    });

    it('sends an image on its own with no empty text block', async () => {
      const [blocks] = await sentBlocks('default', { text: '', images: [{ data: 'iVBOR', mediaType: 'image/png', name: 'shot.png' }] });
      expect(blocks).toEqual([{ type: 'image', data: 'iVBOR', mimeType: 'image/png' }]);
    });

    it('sends nothing when nothing was typed and the image was left out, and keeps the instructions for later', async () => {
      const handle = await new AcpAdapter(def('noimage')).start(config({ appendSystemPrompt: 'Use relative paths.' }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: '', images: [{ data: 'iVBOR', mediaType: 'image/png', name: 'shot.png' }] });
      const failed = await until(handle, 'result');
      expect(failed.at(-1)).toMatchObject({ isError: true, errors: [expect.stringMatching(/^Nothing was sent: .* couldn't take what was attached/)] });
      expect(failed.some((e) => e.type === 'assistant_text')).toBe(false);

      handle.sendMessage({ text: 'echo' });
      const next = await until(handle, 'result');
      handle.close();
      expect((next.find((e) => e.type === 'assistant_text') as { text: string }).text).toMatch(/Use relative paths\.\|echo$/);
    });

    it('says so when an image with no saved copy is left out', async () => {
      const handle = await new AcpAdapter(def('noimage')).start(config());
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'blocks', images: [{ data: 'iVBOR', mediaType: 'image/png', name: 'shot.png' }] });
      const turn = await until(handle, 'result');
      handle.close();
      expect(turn.some((e) => e.type === 'status' && /can't take images, so the attached image was left out/.test(e.message))).toBe(true);
    });
  });

  it('sends Grove\'s instructions ahead of the first prompt of a new session', async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config({ appendSystemPrompt: 'Use relative paths.' }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'echo' });
    const first = await until(handle, 'result');
    expect((first.find((e) => e.type === 'assistant_text') as { text: string }).text)
      .toBe('Instructions from Grove Bench, the app running this conversation:\n\nUse relative paths.|echo');
    handle.sendMessage({ text: 'echo' });
    const second = await until(handle, 'result');
    expect((second.find((e) => e.type === 'assistant_text') as { text: string }).text).toBe('echo');
    handle.close();
  });

  describe("whether the agent has Grove's instructions", () => {
    const told = (events: AdapterEvent[]) => events.some((e) => e.type === 'assistant_text' && e.text.includes('Use relative paths.'));
    async function open(extra: Partial<AcpAgentDefinition> = {}) {
      const handle = await new AcpAdapter({ ...def(), ...extra }).start(config({ appendSystemPrompt: 'Use relative paths.' }));
      await until(handle, 'system_init');
      const turn = async (text: string) => {
        handle.sendMessage({ text });
        return until(handle, 'result');
      };
      const stopped = async () => {
        handle.sendMessage({ text: 'wait' });
        const seen = await until(handle, 'assistant_tool_use');
        await handle.interrupt!();
        return until(handle, 'result', seen);
      };
      return { handle, turn, stopped };
    }

    it('sends them again after a prompt that failed, was refused or was stopped', async () => {
      for (const text of ['fail', 'fail-late', 'refuse', 'wait']) {
        const { handle, turn, stopped } = await open();
        const first = text === 'wait' ? await stopped() : await turn(text);
        expect(first.at(-1), text).toMatchObject({ type: 'result', promptDropped: true });
        const second = await turn('echo');
        expect(told(second), text).toBe(true);
        expect(second.at(-1)).not.toHaveProperty('promptDropped');
        expect(told(await turn('echo')), text).toBe(false);
        handle.close();
      }
    }, SPAWNS_TIMEOUT_MS);

    it('says when the agent turned the prompt down, not when it was stopped or a limit or connection failed it', async () => {
      const { handle, turn, stopped } = await open();
      expect((await turn('refuse')).at(-1)).toMatchObject({ promptDropped: true, promptRefused: true });
      expect((await turn('http-400')).at(-1)).toMatchObject({ promptDropped: true, promptRefused: true });
      // Too big for the model: it would be again.
      expect((await turn('limit max_tokens')).at(-1)).toMatchObject({ promptDropped: true, promptRefused: true });
      // "No quota left".
      for (const ended of [await turn('fail'), await stopped(), await turn('echo')]) expect(ended.at(-1)).not.toHaveProperty('promptRefused');
      handle.close();
      const passing = await open({ passingError: (e) => e.code === 400 });
      const last = (await passing.turn('http-400')).at(-1);
      expect(last).toMatchObject({ promptDropped: true });
      expect(last).not.toHaveProperty('promptRefused');
      passing.handle.close();
    }, SPAWNS_TIMEOUT_MS);

    it.each([{}, { keepsUnfinishedPrompts: true } as const])('sends them again after a limit hit before any answer, and not after one hit later (%o)', async (extra) => {
      const { handle, turn } = await open(extra);
      const unread = (await turn('limit max_tokens')).at(-1);
      expect(unread).toMatchObject({ isError: true, promptDropped: true });
      expect(unread).toMatchObject({ errors: ['Fake Agent hit a token limit before it answered. The message, or the thread so far, may be too big for the model. Send a shorter message, or /clear to start over.'] });
      expect((await turn('limit max_turn_requests')).at(-1)).toMatchObject({ promptDropped: true });
      const later = (await turn('limit max_tokens text')).at(-1);
      expect(later).toMatchObject({ isError: true, errors: ['Fake Agent hit its output token limit.'] });
      expect(later).not.toHaveProperty('promptDropped');
      expect((await turn('limit max_tokens plan')).at(-1)).not.toHaveProperty('promptDropped');
      expect(told(await turn('echo'))).toBe(false);
      handle.close();

      const again = await open(extra);
      await again.turn('limit max_tokens');
      expect(told(await again.turn('echo'))).toBe(true);
      again.handle.close();
    }, SPAWNS_TIMEOUT_MS);

    it('takes them as read once an agent that keeps such prompts has begun its answer', async () => {
      const { handle, turn, stopped } = await open({ keepsUnfinishedPrompts: true });
      expect((await turn('fail')).at(-1)).toMatchObject({ promptDropped: true });
      expect((await stopped()).at(-1)).not.toHaveProperty('promptDropped');
      expect(told(await turn('echo'))).toBe(false);
      handle.close();
    });

    it('keeps them for the message after a slash command, which has to lead', async () => {
      const { handle, turn } = await open();
      expect((await turn('/compress all')).find((e) => e.type === 'assistant_text')).toMatchObject({ text: '/compress all' });
      expect(told(await turn('echo'))).toBe(true);
      handle.close();
    });

    it("sends them with text that only looks like one of the agent's commands", async () => {
      const { handle, turn } = await open();
      expect(told(await turn('/etc/hosts is wrong'))).toBe(true);
      handle.close();
    });
  });

  it('starts Grove\'s stdio bridge for an agent without HTTP MCP, and its tools work', async () => {
    const adapter = new AcpAdapter(def('nohttp'));
    const memoryOperations = {
      list: () => [],
      read: (p: string) => (p === 'repo/overview.md' ? '# Overview' : null),
      write: () => {},
      delete: () => false,
      search: async () => ({ words: [], hits: [], total: 0 }),
    };
    const handle = await adapter.start(config({ memoryOperations }));
    await until(handle, 'system_init');

    handle.sendMessage({ text: 'mcp' });
    const told = await until(handle, 'result');
    const env = ['ELECTRON_RUN_AS_NODE', 'GROVE_MCP_URL', 'GROVE_MCP_AUTHORIZATION'];
    // On Windows the bridge also gets SystemRoot (see launch.ts).
    if (process.platform === 'win32' && process.env.SystemRoot) env.push('SystemRoot');
    expect(JSON.parse((told.find((e) => e.type === 'assistant_text') as { text: string }).text)).toEqual([
      { type: 'stdio', name: 'grove-memory', env },
    ]);

    // The fake agent starts the bridge as a real process and calls memory_read.
    handle.sendMessage({ text: 'mcp-call' });
    const called = await until(handle, 'result');
    expect((called.find((e) => e.type === 'assistant_text') as { text: string }).text).toBe('# Overview');
    handle.close();
  });

  it('says a server of Grove\'s is connected once the agent has come to it, and not before', async () => {
    const handle = await new AcpAdapter(def()).start(config({ memoryOperations: memoryOperations() }));
    const init = (await until(handle, 'system_init')).at(-1);
    expect(init).toMatchObject({ mcpServers: [{ name: 'grove-memory', status: 'pending' }] });
    handle.sendMessage({ text: `steps ${JSON.stringify([{ server: 'grove-memory', call: 'memory_list', args: {} }])}` });
    await until(handle, 'result');
    expect(await handle.listMcpServers!()).toEqual([{ name: 'grove-memory', status: 'connected' }]);
    handle.close();
  });

  it('says so when the agent never comes to it', async () => {
    const now = vi.spyOn(Date, 'now');
    try {
      const handle = await new AcpAdapter(def()).start(config({ memoryOperations: memoryOperations() }));
      await until(handle, 'system_init');
      const later = performance.timeOrigin + performance.now() + 60_000;
      now.mockImplementation(() => later);
      expect(await handle.listMcpServers!()).toEqual([{ name: 'grove-memory', status: 'failed', error: expect.stringContaining("hasn't connected") }]);
      handle.close();
    } finally {
      now.mockRestore();
    }
  });

  it('tells an agent with trust of its own the user\'s answer, and the user once what a no turns off', async () => {
    const start = vi.fn((_env: object, _cwd: string, skip: boolean): { env: Record<string, string>; mcpOff?: string } => (skip ? { env: {}, mcpOff: 'Not trusted.' } : { env: { FAKE_SPAWN: 'trusted' } }));
    const projectTrust = { runs: async () => null, start };
    const adapter = new AcpAdapter({ ...def(), projectTrust });
    expect(await adapter.projectRuns!(cwd)).toBeNull();
    expect(new AcpAdapter(def()).projectRuns).toBeUndefined();

    const yes = await adapter.start(config({ memoryOperations: memoryOperations() }));
    await until(yes, 'system_init');
    yes.sendMessage({ text: 'env' });
    expect((await until(yes, 'result')).find((e) => e.type === 'assistant_text')).toMatchObject({ text: expect.stringContaining('"trusted"') });
    yes.close();

    const warnings: AdapterEvent[] = [];
    for (let i = 0; i < 2; i++) {
      const no = await adapter.start(config({ memoryOperations: memoryOperations(), skipProjectSettings: true }));
      await until(no, 'system_init');
      expect(await no.listMcpServers!()).toEqual([{ name: 'grove-memory', status: 'disabled', error: 'Not trusted.' }]);
      no.sendMessage({ text: 'env' });
      warnings.push(...(await until(no, 'result')).filter((e) => e.type === 'status'));
      no.close();
    }
    expect(warnings).toEqual([expect.objectContaining({ level: 'warning', message: expect.stringContaining('Not trusted.') })]);
  });

  it("says in the instructions that Grove's tools are off when the agent starts no MCP server", async () => {
    const start = (_env: object, _cwd: string, skip: boolean) => (skip ? { env: {}, mcpOff: 'Not trusted.' } : { env: {} });
    const adapter = new AcpAdapter({ ...def(), projectTrust: { runs: async () => null, start } });
    const told = async (skipProjectSettings: boolean) => {
      const handle = await adapter.start(config({ memoryOperations: memoryOperations(), skipProjectSettings, appendSystemPrompt: 'Save with memory_write.' }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'echo' });
      const reply = (await until(handle, 'result')).find((e) => e.type === 'assistant_text');
      handle.close();
      return reply?.type === 'assistant_text' ? reply.text : '';
    };
    expect(await told(true)).toMatch(/you can't use.*grove-memory[\s\S]*Save with memory_write\./);
    expect(await told(false)).not.toContain("you can't use");
  });

  it("doesn't clear a thread onto project settings the user hasn't answered about", async () => {
    const adapter = new AcpAdapter({ ...def(), projectTrust: { runs: async () => null, start: () => ({ env: {} }) } });
    const handle = await adapter.start(config({ onProjectSettingsChange: async () => false }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: '/clear' });
    const refused = await until(handle, 'result');
    expect(refused.at(-1)).toMatchObject({ isError: true, errors: [expect.stringContaining('settings changed')] });
    expect(refused.some((e) => e.type === 'conversation_cleared')).toBe(false);
    handle.close();
  });

  describe('a call to a Preview tool that acts', () => {
    const evalCall = (script: string) => ({ call: 'preview_eval', args: { script } });
    /** An agent's request about it, named the way OpenCode does. */
    const evalAsk = (script: string, id = 'e1') => ({ toolCallId: id, kind: 'other', title: 'grove-preview_preview_eval', rawInput: { script } });

    /** Run `steps` in one turn. `ran` is what reached the page. */
    async function run(steps: object[], overrides: Partial<AdapterConfig> = {}, over: Partial<AcpAgentDefinition> = {}, scenario = 'default') {
      const ran: string[] = [];
      const previewOperations = {
        evaluate: async (script: string) => { ran.push(script); return `ran ${script}`; },
        click: async () => { ran.push('click'); return 'clicked'; },
        read: async () => 'the page',
      } as unknown as NonNullable<AdapterConfig['previewOperations']>;
      const asked: PermissionRequest[] = [];
      const onPermissionRequest = async (req: PermissionRequest): Promise<PermissionResponse> => {
        asked.push(req);
        return { behavior: 'allow', updatedInput: {} };
      };
      const handle = await new AcpAdapter({ ...def(scenario), ...over }).start(config({ previewOperations, onPermissionRequest, ...overrides }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: `steps ${JSON.stringify(steps)}` });
      const events = await until(handle, 'result');
      handle.close();
      const said = events.find((e) => e.type === 'assistant_text') as { text: string } | undefined;
      return { ran, asked, said: said ? JSON.parse(said.text) as string[] : null };
    }

    it('is asked about by itself when the agent calls it without asking', async () => {
      const { ran, asked } = await run([evalCall('1')]);
      expect(asked).toMatchObject([{ toolName: 'mcp__grove-preview__preview_eval', toolInput: { script: '1' }, toolView: { mcp: { server: 'grove-preview', tool: 'preview_eval' } } }]);
      expect(ran).toEqual(['1']);
    });

    it('is asked about through the stdio bridge too, and doesn\'t run after a no', async () => {
      const onPermissionRequest = vi.fn(async (): Promise<PermissionResponse> => ({ behavior: 'deny', message: 'Not now' }));
      const { ran, said } = await run([evalCall('1')], { onPermissionRequest }, {}, 'nohttp');
      expect(onPermissionRequest).toHaveBeenCalledTimes(1);
      expect(said).toEqual(['Not now']);
      expect(ran).toEqual([]);
    }, SPAWNS_TIMEOUT_MS);

    it('isn\'t asked about twice when the agent asked', async () => {
      const { ran, asked } = await run([{ ask: evalAsk('1'), ...evalCall('1') }]);
      expect(asked).toHaveLength(1);
      expect(ran).toEqual(['1']);
    });

    it('is asked about again when it isn\'t what the yes was for, or comes a second time', async () => {
      const { asked } = await run([{ ask: evalAsk('1'), ...evalCall('2') }, evalCall('1'), evalCall('1')]);
      expect(asked.map((r) => r.toolInput)).toEqual([{ script: '1' }, { script: '2' }, { script: '1' }]);
    });

    it('keeps the input of a call whose request comes with an empty one', async () => {
      const show = evalAsk('1');
      const { asked } = await run([{ show, ask: { ...show, rawInput: {} }, ...evalCall('1') }]);
      expect(asked.map((r) => r.toolInput)).toEqual([{ script: '1' }]);
    });

    it('is refused by a deny rule, and runs under "always allow" whatever name that was given for', async () => {
      const denied = await run([evalCall('1')], { toolDenyRules: [{ pattern: 'mcp(grove-preview__preview_eval)' }] });
      expect(denied).toMatchObject({ ran: [], asked: [] });
      const always = await run([evalCall('1')], { alwaysAllowedTools: new Set(['grove-preview_preview_eval']) });
      expect(always).toMatchObject({ ran: ['1'], asked: [] });
    });

    it('is held by the thread\'s limits once', async () => {
      const beforeToolUse = vi.fn(async (): Promise<'continue' | 'stop'> => 'continue');
      await run([{ ask: evalAsk('1'), ...evalCall('1') }], { beforeToolUse });
      expect(beforeToolUse).toHaveBeenCalledTimes(1);
      const stopped = await run([evalCall('1')], { beforeToolUse: async () => 'stop' });
      expect(stopped).toMatchObject({ ran: [], asked: [] });
    });

    it('leaves the tools that only look alone, unless a rule denies them', async () => {
      const look = { call: 'preview_read', args: {} };
      expect(await run([look])).toMatchObject({ asked: [], said: ['the page'] });
      expect((await run([look], { toolDenyRules: [{ pattern: 'mcp(grove-preview__*)' }] })).said).not.toEqual(['the page']);
    });

    it('counts a yes to a title that shows every argument', async () => {
      const ask = (title: string) => ({
        toolCallId: 'g1', kind: 'other', title, _meta: { 'gemini-cli': { mcp: { server_name: 'grove-preview', tool_name: 'preview_eval' } } },
      });
      const gemini = ACP_PRESETS.find((p) => p.id === 'gemini-cli')!;
      const over = { readCall: gemini.readCall, titleShowsArguments: gemini.titleShowsArguments };
      expect((await run([{ ask: ask('preview_eval(script: 1)'), ...evalCall('1') }], {}, over)).asked).toHaveLength(1);
      expect((await run([{ ask: ask('preview_eval(script: 1)'), ...evalCall('2') }], {}, over)).asked).toHaveLength(2);
    });

    it('doesn\'t run after a stop on a yes given before it', async () => {
      const evaluate = vi.fn(async () => 'ran');
      const handle = await new AcpAdapter(def()).start(config({
        previewOperations: { evaluate } as unknown as NonNullable<AdapterConfig['previewOperations']>,
        onPermissionRequest: async () => ({ behavior: 'allow', updatedInput: {} }),
      }));
      await until(handle, 'system_init');
      const waiting = { toolCallId: 'w1', kind: 'read', title: 'Waiting' };
      handle.sendMessage({ text: `steps ${JSON.stringify([{ ask: evalAsk('1') }, { show: waiting, wait: true, ...evalCall('1') }])}` });
      const seen: AdapterEvent[] = [];
      while (!seen.some((e) => e.type === 'assistant_tool_use' && e.toolUseId === 'w1')) await until(handle, 'assistant_tool_use', seen);
      const ended = until(handle, 'result');
      await handle.interrupt!();
      const said = (await ended).find((e) => e.type === 'assistant_text') as { text: string };
      expect(JSON.parse(said.text)).toEqual(['ok', 'The turn was stopped, so this call did not run.']);
      expect(evaluate).not.toHaveBeenCalled();
      handle.close();
    });

    it.each(['interrupt', 'close'] as const)('is answered no by %s while it waits', async (how) => {
      const evaluate = vi.fn(async () => 'ran');
      let ask!: () => void;
      const asked = new Promise<void>((resolve) => { ask = resolve; });
      const handle = await new AcpAdapter(def()).start(config({
        previewOperations: { evaluate } as unknown as NonNullable<AdapterConfig['previewOperations']>,
        onPermissionRequest: () => { ask(); return new Promise<PermissionResponse>(() => {}); },
      }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: `steps ${JSON.stringify([evalCall('1'), evalCall('2')])}` });
      await asked;
      if (how === 'close') {
        handle.close();
      } else {
        const events = until(handle, 'result');
        await handle.interrupt!();
        // The one after it is refused too, without asking.
        const said = (await events).find((e) => e.type === 'assistant_text') as { text: string };
        const refused = 'The turn was stopped, so this call did not run.';
        expect(JSON.parse(said.text)).toEqual([refused, refused]);
        handle.close();
      }
      for await (const event of handle.events) void event;
      expect(evaluate).not.toHaveBeenCalled();
    });
  });

  it('says how to sign in when the agent needs it, and remembers it is signed out', async () => {
    const adapter = new AcpAdapter(def('auth'));
    const handle = await adapter.start(config());
    const events: AdapterEvent[] = [];
    for await (const e of handle.events) events.push(e);
    expect(events.find((e) => e.type === 'error')).toMatchObject({ auth: true, message: expect.stringContaining('Run "fake" in a terminal') });
    expect(await adapter.checkPrerequisites()).toMatchObject({ available: true, authenticated: false, authMessage: 'Authentication required' });
  });

  it('passes on the agent\'s reason, and signs in with the saved key when the agent offers that', async () => {
    const keyDef: AcpAgentDefinition = { ...def('keyauth'), apiKey: { envVar: 'FAKE_KEY_VAR', label: 'Fake key', helpUrl: 'https://example.com', authMethodId: 'fake-api-key' } };

    const withoutKey = await new AcpAdapter(keyDef).start(config());
    const failed: AdapterEvent[] = [];
    for await (const e of withoutKey.events) failed.push(e);
    expect(failed.find((e) => e.type === 'error')).toMatchObject({
      auth: true,
      message: expect.stringMatching(/^Fake Agent needs you to sign in: This client is no longer supported\. Run "fake".*or save a Fake key/),
    });

    // A saved key the agent turns down is flagged, so new threads ask again.
    savedKeys.set('fake-acp', 'bad-key');
    const refused = await new AcpAdapter(keyDef).start(config());
    const refusedEvents: AdapterEvent[] = [];
    for await (const e of refused.events) refusedEvents.push(e);
    expect(refusedEvents.find((e) => e.type === 'error')).toMatchObject({ auth: true, keyRejected: true });

    savedKeys.set('fake-acp', 'good-key');
    const adapter = new AcpAdapter(keyDef);
    const handle = await adapter.start(config());
    await until(handle, 'system_init');
    expect(signIn.get('fake-acp')?.signedIn).toBe(true);
    handle.close();
  }, SPAWNS_TIMEOUT_MS);

  it('reads the installed version of an agent whose version matters, once', async () => {
    const plain = await new AcpAdapter({ ...def(), command: 'node' }).checkPrerequisites();
    expect(plain).not.toHaveProperty('testedVersion');
    expect(plain).not.toHaveProperty('version');

    const run = vi.spyOn(agentHost, 'run');
    const adapter = new AcpAdapter({ ...def(), command: 'node', testedVersion: '1.2.3' });
    const wanted = { available: true, testedVersion: '1.2.3', version: process.versions.node };
    expect(await adapter.checkPrerequisites()).toMatchObject(wanted);
    expect(await adapter.checkPrerequisites()).toMatchObject(wanted);
    expect(run).toHaveBeenCalledTimes(1);

    run.mockRestore();
  }, SPAWNS_TIMEOUT_MS);

  it('asks an agent that did not say its version again, but not at every check', async () => {
    const run = vi.spyOn(agentHost, 'run').mockRejectedValueOnce(new Error('timed out'));
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const adapter = new AcpAdapter({ ...def(), command: 'node', testedVersion: '1.2.3' });
      // It still counts as installed. Checks at the same time share the answer.
      for (const silent of await Promise.all([adapter.checkPrerequisites(), adapter.checkPrerequisites()])) {
        expect(silent).toMatchObject({ available: true, testedVersion: '1.2.3' });
        expect(silent).not.toHaveProperty('version');
      }
      now += VERSION_RETRY_MS - 1;
      expect(await adapter.checkPrerequisites()).not.toHaveProperty('version');
      expect(run).toHaveBeenCalledTimes(1);
      now += 1;
      expect(await adapter.checkPrerequisites()).toMatchObject({ version: process.versions.node });
      now += VERSION_RETRY_MS;
      await adapter.checkPrerequisites();
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
      run.mockRestore();
    }
  }, SPAWNS_TIMEOUT_MS);

  it('uses the saved key when the agent is set to another sign-in that works, and asks only then', async () => {
    let setTo: string | null = 'google';
    const adapter = new AcpAdapter({
      ...def('othersignin'),
      apiKey: { envVar: 'FAKE_KEY_VAR', label: 'Fake key', helpUrl: 'https://example.com', authMethodId: 'fake-api-key' },
      signInMethod: () => setTo,
    });
    const signedInWithKey = async () => {
      const handle = await adapter.start(config());
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'env' });
      const seen = await until(handle, 'result');
      handle.close();
      const reply = seen.find((e) => e.type === 'assistant_text') as { text: string };
      return (JSON.parse(reply.text) as { keySignedIn: boolean }).keySignedIn;
    };

    // No key saved: its own sign-in is left alone.
    expect(await signedInWithKey()).toBe(false);
    savedKeys.set('fake-acp', 'good-key');
    expect(await signedInWithKey()).toBe(true);
    // Already set to the key, it isn't asked again.
    setTo = 'fake-api-key';
    expect(await signedInWithKey()).toBe(false);

    setTo = 'google';
    savedKeys.set('fake-acp', 'bad-key');
    const refused: AdapterEvent[] = [];
    for await (const e of (await adapter.start(config())).events) refused.push(e);
    expect(refused.find((e) => e.type === 'error')).toMatchObject({ auth: true, keyRejected: true });
  }, SPAWNS_TIMEOUT_MS);

  it('leaves the agent the sign-in it has unless the saved key works', async () => {
    let answer: boolean | null = null;
    let setTo = 'google';
    const verifyApiKey = vi.fn(async () => answer);
    const adapter = new AcpAdapter({
      ...def('othersignin'),
      apiKey: { envVar: 'FAKE_KEY_VAR', label: 'Fake key', helpUrl: 'https://example.com', authMethodId: 'fake-api-key' },
      signInMethod: () => setTo,
      verifyApiKey,
      keyMayBeRefused: (e) => e.code === 400,
    });
    savedKeys.set('fake-acp', 'good-key');
    const start = async () => {
      const handle = await adapter.start(config());
      const seen = await until(handle, 'system_init');
      handle.sendMessage({ text: 'env' });
      seen.push(...await until(handle, 'result'));
      const reply = seen.find((e) => e.type === 'assistant_text') as { text: string };
      return { handle, seen, keySignedIn: (JSON.parse(reply.text) as { keySignedIn: boolean }).keySignedIn };
    };

    // It couldn't be checked: the thread says so, and a turn that fails on
    // the agent's own sign-in isn't the key's fault.
    const own = await start();
    expect(own.keySignedIn).toBe(false);
    expect(own.seen.find((e) => e.type === 'status')).toMatchObject({ level: 'warning', message: expect.stringMatching(/^Grove Bench couldn't check the saved Fake key, so Fake Agent uses its own sign-in for now\./) });
    own.handle.sendMessage({ text: 'http-400' });
    expect((await until(own.handle, 'result')).some((e) => e.type === 'error')).toBe(false);
    own.handle.close();
    expect(keyChecks).toEqual([['fake-acp', null]]);

    // Refused: the thread and Settings say so, and nothing is switched.
    answer = false;
    const refused: AdapterEvent[] = [];
    for await (const e of (await adapter.start(config())).events) refused.push(e);
    expect(refused.find((e) => e.type === 'error')).toMatchObject({ auth: true, keyRejected: true, message: expect.stringMatching(/^The saved Fake key was refused, so Fake Agent keeps its own sign-in\./) });
    expect(await adapter.checkSignIn!()).toMatchObject({ signedIn: false });
    expect(keyChecks.slice(1)).toEqual([['fake-acp', false], ['fake-acp', false]]);

    answer = true;
    const switched = await start();
    expect(switched.keySignedIn).toBe(true);
    expect(switched.seen.some((e) => e.type === 'status')).toBe(false);
    switched.handle.close();
    // Once switched, a start doesn't ask the provider again.
    setTo = 'fake-api-key';
    verifyApiKey.mockClear();
    (await start()).handle.close();
    expect(verifyApiKey).not.toHaveBeenCalled();
  }, SPAWNS_TIMEOUT_MS);

  it('blames the agent\'s own sign-in when that is refused and the saved key could not be checked', async () => {
    const adapter = new AcpAdapter({
      ...def('keyauth'),
      apiKey: { envVar: 'FAKE_KEY_VAR', label: 'Fake key', helpUrl: 'https://example.com', authMethodId: 'fake-api-key' },
      signInMethod: () => 'google',
      verifyApiKey: async () => null,
    });
    savedKeys.set('fake-acp', 'good-key');
    const events: AdapterEvent[] = [];
    for await (const e of (await adapter.start(config())).events) events.push(e);
    const error = events.find((e) => e.type === 'error');
    expect(error).toMatchObject({ auth: true, message: expect.stringMatching(/no longer supported.*couldn't check the saved Fake key/) });
    expect(error).not.toHaveProperty('keyRejected');
  }, SPAWNS_TIMEOUT_MS);

  it('flags a saved key its provider refuses in the middle of a thread, after one check', async () => {
    let answer: boolean | null = false;
    const verifyApiKey = vi.fn(async () => answer);
    const adapter = new AcpAdapter({
      ...def(),
      apiKey: { envVar: 'FAKE_KEY_VAR', label: 'Fake key', helpUrl: 'https://example.com' },
      verifyApiKey,
      keyMayBeRefused: (e) => e.code === 400,
    });
    const handle = await adapter.start(config());
    await until(handle, 'system_init');
    const failedTurn = async () => {
      handle.sendMessage({ text: 'http-400' });
      return until(handle, 'result');
    };

    // No key saved: there is nothing to check.
    expect((await failedTurn()).at(-1)).toMatchObject({ isError: true, errors: ['API key not valid'] });
    expect(verifyApiKey).not.toHaveBeenCalled();

    savedKeys.set('fake-acp', 'old-key');
    const refused = await failedTurn();
    expect(verifyApiKey.mock.calls).toEqual([['old-key']]);
    expect(refused.find((e) => e.type === 'error')).toMatchObject({ auth: true, keyRejected: true, message: expect.stringContaining('API key not valid') });
    expect(refused.at(-1)).not.toHaveProperty('errors');
    expect(signIn.get('fake-acp')).toMatchObject({ signedIn: false });

    // A key that works, or one that couldn't be checked, isn't flagged.
    for (answer of [true, null]) {
      const other = await failedTurn();
      expect(other.some((e) => e.type === 'error')).toBe(false);
      expect(other.at(-1)).toMatchObject({ isError: true, errors: ['API key not valid'] });
    }
    handle.close();
  }, SPAWNS_TIMEOUT_MS);

  it('checks sign-in by opening a session it throws away', async () => {
    const checked = new AcpAdapter(def());
    // Never checked: assumed fine, and said to be unchecked.
    expect(await checked.checkPrerequisites()).toMatchObject({ authenticated: true, authUnchecked: true });
    expect(await new AcpAdapter(def()).checkSignIn!()).toEqual({ signedIn: true });
    // Once a check got in, that is known rather than assumed.
    expect(await checked.checkPrerequisites()).toMatchObject({ authenticated: true });
    expect(await checked.checkPrerequisites()).not.toHaveProperty('authUnchecked');
    expect(await new AcpAdapter(def('auth')).checkSignIn!()).toEqual({ signedIn: false, message: 'Authentication required' });
    expect(signIn.get('fake-acp')).toMatchObject({ signedIn: false });
    // An agent without Check sign-in isn't held back by an old refusal.
    expect(await new AcpAdapter({ ...def(), command: process.execPath, cliSignIn: undefined }).checkPrerequisites()).toMatchObject({ authenticated: true, authUnchecked: true });
    // Agents without a CLI sign-in aren't started just to check.
    expect(new AcpAdapter({ ...def(), cliSignIn: undefined }).checkSignIn).toBeUndefined();
  }, SPAWNS_TIMEOUT_MS);

  it('can\'t tell whether a program that doesn\'t start is signed in', async () => {
    expect((await new AcpAdapter({ ...def(), command: 'definitely-not-an-acp-agent-xyz' }).checkSignIn!()).signedIn).toBeNull();
  }, SPAWNS_TIMEOUT_MS);

  it('reports a program that does not start', async () => {
    const adapter = new AcpAdapter({ ...def(), command: 'definitely-not-an-acp-agent-xyz' });
    const handle = await adapter.start(config());
    const events: AdapterEvent[] = [];
    for await (const e of handle.events) events.push(e);
    expect(events.some((e) => e.type === 'error')).toBe(true);
    expect((await adapter.checkPrerequisites()).available).toBe(false);
  }, SPAWNS_TIMEOUT_MS);

  it('reports no pid once its process is lost with its host, as Claude Code does: Windows may give the pid to another', async () => {
    const received = vi.spyOn(HostedProcess.prototype, 'receive');
    let pid: number | undefined;
    try {
      const handle = await new AcpAdapter(def()).start(config());
      await until(handle, 'system_init');
      pid = handle.processId!();
      expect(pid).toEqual(expect.any(Number));
      const proc = (received.mock.contexts as HostedProcess[]).find((p) => p.pid === pid)!;
      // As when the agent host dies: no exit code, stopped by SIGKILL.
      proc.lost(true);
      expect([proc.exitCode, proc.signalCode]).toEqual([null, 'SIGKILL']);
      expect(handle.processId!()).toBeUndefined();
      handle.close();
    } finally {
      received.mockRestore();
      // lost() only ends it here; the host's exit kills it in the app.
      if (pid !== undefined) try { process.kill(pid); } catch { /* already gone */ }
    }
  }, SPAWNS_TIMEOUT_MS);

  it('kills its agent with its process tree for a close straight after start(), saying which pid', async () => {
    const handle = await new AcpAdapter(def()).start(config());
    try {
      const running = handle.processId!();
      expect(running).toEqual(expect.any(Number));
      await expect(handle.killProcessTree!()).resolves.toBe(running);
      await vi.waitFor(() => expect(handle.processId!()).toBeUndefined());
    } finally {
      handle.close();
    }
  }, SPAWNS_TIMEOUT_MS);

  it('says so once when the thread goes to a mode of the agent\'s that may not ask', async () => {
    const note = vi.fn((mode: { id: string; name: string }) => (mode.id === 'default' ? null : `${mode.name} may not ask`));
    const adapter = new AcpAdapter({ ...def(), modeNote: note });
    const handle = await adapter.start(config());
    await until(handle, 'system_init');
    await handle.setControl!('acp:mode', 'yolo');
    await handle.setControl!('acp:mode', 'default');
    await handle.setControl!('acp:mode', 'yolo');
    handle.sendMessage({ text: 'hello' });
    const seen = await until(handle, 'result');
    expect(seen.filter((e) => e.type === 'status')).toEqual([{ type: 'status', level: 'warning', message: 'YOLO may not ask' }]);
    handle.close();
  });

  it('tells the agent\'s settings which tool servers Grove gives the thread, and none for a background request', async () => {
    const given: Array<string[]> = [];
    const adapter = new AcpAdapter({
      ...def(),
      spawnEnv: (_env, { groveServers }) => { given.push([...groveServers ?? []]); return {}; },
    });
    const handle = await adapter.start(config({ memoryOperations: memoryOperations() }));
    await until(handle, 'system_init');
    handle.close();
    await adapter.generateText('sys', 'env', { cwd });
    expect(given).toEqual([['grove-memory'], []]);
  });

  it('keeps the agent\'s own defaults when a conversation changes a control', async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config());
    await until(handle, 'system_init');
    await handle.setControl!('acp:mode', 'yolo');
    await handle.setControl!('acp:effort', 'high');
    const defaults = Object.fromEntries(adapter.getControls().map((c) => [c.id, c.default]));
    expect(defaults).toMatchObject({ 'acp:mode': 'default', 'acp:effort': 'low' });
    handle.close();
  });

  it('runs messages queued during start-up one at a time', async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config());
    // Both arrive before the session is ready; the fake agent refuses overlap.
    handle.sendMessage({ text: 'echo' });
    handle.sendMessage({ text: 'echo' });
    const first = await until(handle, 'result');
    const second = await until(handle, 'result');
    expect(first.at(-1)).toMatchObject({ isError: false });
    expect(second.at(-1)).toMatchObject({ isError: false });
    handle.close();
  });

  it('fails a stop before the agent has started, so it is ended, and drops the message', async () => {
    const adapter = new AcpAdapter(def());
    const handle = await adapter.start(config());
    handle.sendMessage({ text: 'ask' });
    await expect(handle.interrupt!()).rejects.toMatchObject({ name: 'PromptUnsentError', message: 'Fake Agent had not finished starting' });
    handle.sendMessage({ text: 'echo' });
    const events = await until(handle, 'result');
    // One turn, the second message's: 'ask' would have asked a permission.
    expect(events.filter((e) => e.type === 'result')).toHaveLength(1);
    expect(events.some((e) => e.type === 'assistant_text' && e.text.includes('echo'))).toBe(true);
    expect(events.at(-1)).toMatchObject({ isError: false });
    handle.close();
  });

  it('shows what the agent is on when it refuses a saved choice as it starts', async () => {
    const handle = await new AcpAdapter(def('unwilling')).start(config({ controls: { 'acp:effort': 'high', 'acp:mode': 'yolo' } }));
    const events = await until(handle, 'system_init');
    handle.close();
    expect(events.filter((e) => e.type === 'agent_controls')).toEqual([
      { type: 'agent_controls', values: { 'acp:effort': 'low', 'acp:mode': 'default' } },
    ]);
  });

  describe('choices the agent is slow to take', () => {
    /** An agent that answers no choice before `release()`. */
    function held(env: Record<string, string> = {}, args: string[] = def().args) {
      const file = path.join(cwd, 'release');
      return {
        agent: { ...def('held'), args, env: { FAKE_ACP_SCENARIO: 'held', FAKE_ACP_RELEASE: file, ...env } },
        release: () => { fs.writeFileSync(file, ''); },
      };
    }
    const state = async (handle: AgentQueryHandle, seen: AdapterEvent[] = []) => {
      handle.sendMessage({ text: 'state' });
      const events = await until(handle, 'result', seen);
      return JSON.parse((events.findLast((e) => e.type === 'assistant_text') as { text: string }).text) as unknown;
    };
    const reports = (events: AdapterEvent[]) => events.filter((e) => e.type === 'agent_model' || e.type === 'agent_controls');

    /** Start with saved choices, and go past the wait for them. */
    async function pastTheWait() {
      const { agent, release } = held();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        const handle = await new AcpAdapter(agent).start(config({ model: 'm2', controls: { 'acp:effort': 'high', 'acp:mode': 'yolo' } }));
        const starting = until(handle, 'system_init');
        while (handle.getSessionId() === null) await new Promise((resolve) => { setImmediate(resolve); });
        await vi.advanceTimersByTimeAsync(CHOICES_TIMEOUT_MS);
        // Each of the others still gets its own wait.
        await vi.advanceTimersByTimeAsync(2 * CHOICE_WAIT_MS);
        await vi.advanceTimersByTimeAsync(1_000);
        return { handle, release, started: await starting };
      } finally {
        vi.useRealTimers();
      }
    }

    it("says it hasn't heard, and reports each once the agent has taken it", async () => {
      const { handle, release, started } = await pastTheWait();
      expect(started.find((e) => e.type === 'status')).toMatchObject({
        message: "Fake Agent hasn't answered about this thread's saved model (Model 2) or Effort (High) or Agent mode (YOLO), so it goes on with its own for now. The message box shows it if the agent still takes it.",
      });
      expect(started.at(-1)).toMatchObject({ model: 'm1' });

      release();
      const seen: AdapterEvent[] = [];
      await until(handle, 'agent_model', seen);
      await until(handle, 'agent_controls', seen);
      await until(handle, 'agent_controls', seen);
      expect(reports(seen)).toEqual([
        { type: 'agent_model', model: 'm2' },
        { type: 'agent_controls', values: { 'acp:effort': 'high' } },
        { type: 'agent_controls', values: { 'acp:mode': 'yolo' } },
      ]);
      expect(await state(handle)).toEqual({ model: 'm2', effort: 'high', mode: 'yolo' });
      handle.close();
    }, SPAWNS_TIMEOUT_MS);

    it("doesn't report one over what the user has picked since", async () => {
      const { handle, release } = await pastTheWait();
      const picked = Promise.all([handle.setModel!('m1'), handle.setControl!('acp:mode', 'default')]);
      release();
      await picked;
      const seen: AdapterEvent[] = [];
      expect(await state(handle, seen)).toEqual({ model: 'm1', effort: 'high', mode: 'default' });
      expect(reports(seen).filter((e) => e.type === 'agent_model')).toEqual([{ type: 'agent_model', model: 'm1' }]);
      expect(reports(seen)).not.toContainEqual({ type: 'agent_controls', values: { 'acp:mode': 'yolo' } });
      handle.close();
    }, SPAWNS_TIMEOUT_MS);

    it.each([['before it has a session', { FAKE_ACP_HOLD_NEW: '1' }], ['while it takes the saved ones', {}]])('applies what the user picks as it starts, %s, after the saved ones', async (_when, env) => {
      const { agent, release } = held(env);
      const handle = await new AcpAdapter(agent).start(config({ model: 'm1', controls: { 'acp:effort': 'high', 'acp:mode': 'yolo' } }));
      if (!('FAKE_ACP_HOLD_NEW' in env)) while (handle.getSessionId() === null) await new Promise((resolve) => { setImmediate(resolve); });
      // The last of several counts, also one that is what the agent is still on.
      const picked = Promise.all([
        handle.setModel!('m2'), handle.setControl!('acp:mode', 'yolo'), handle.setControl!('acp:mode', 'default'),
      ]);
      release();
      const started = await until(handle, 'system_init');
      await picked;
      expect(started.at(-1)).toMatchObject({ model: 'm2' });
      expect(reports(started).at(-1)).toEqual({ type: 'agent_controls', values: { 'acp:mode': 'default' } });
      expect(await state(handle)).toEqual({ model: 'm2', effort: 'high', mode: 'default' });
      handle.close();
    }, SPAWNS_TIMEOUT_MS);

    it('lets a pick go when the start fails or the thread is closed first, for the next start', async () => {
      const failing = await new AcpAdapter(def('auth')).start(config());
      await expect(failing.setModel!('m2')).resolves.toBeUndefined();
      const { agent } = held({ FAKE_ACP_HOLD_NEW: '1' });
      const closed = await new AcpAdapter(agent).start(config());
      const picked = closed.setControl!('acp:mode', 'yolo');
      closed.close();
      await expect(picked).resolves.toBeUndefined();
    }, SPAWNS_TIMEOUT_MS);
  });

  it("says what the agent stays on when it turns the user's choice down, also as it starts", async () => {
    const handle = await new AcpAdapter(def('unwilling')).start(config());
    const early = handle.setControl!('acp:mode', 'yolo');
    const starting = until(handle, 'system_init');
    await expect(early).rejects.toThrow('Not now');
    expect((await starting).filter((e) => e.type === 'agent_controls')).toEqual([{ type: 'agent_controls', values: { 'acp:mode': 'default' } }]);
    await expect(handle.setModel!('m2')).rejects.toThrow('Not now');
    expect((await until(handle, 'agent_model')).at(-1)).toEqual({ type: 'agent_model', model: 'm1' });
    handle.close();
  });

  it('goes on without a saved choice the agent never answers, and says which', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const adapter = new AcpAdapter(def('deaf'));
      const handle = await adapter.start(config({ model: 'm2', controls: { 'acp:effort': 'high', 'acp:mode': 'yolo' } }));
      const starting = until(handle, 'system_init');
      // The fake agent opens the session in real time.
      while (handle.getSessionId() === null) await new Promise((resolve) => { setImmediate(resolve); });
      await vi.advanceTimersByTimeAsync(CHOICES_TIMEOUT_MS);
      await vi.advanceTimersByTimeAsync(2 * CHOICE_WAIT_MS);
      await vi.advanceTimersByTimeAsync(1_000);
      const events = await starting;
      expect(events.find((e) => e.type === 'status' && e.level === 'warning')).toMatchObject({
        message: expect.stringContaining("hasn't answered about this thread's saved model (Model 2) or Effort (High) or Agent mode (YOLO)"),
      });
      expect(events.at(-1)).toMatchObject({ model: 'm1' });
      handle.close();
    } finally {
      vi.useRealTimers();
    }
  }, SPAWNS_TIMEOUT_MS);

  it("runs Grove's memory tools and reads of attached files without asking, as for Claude Code", async () => {
    const attachmentsDir = path.join(cwd, '..', 'attachments-s1');
    const adapter = new AcpAdapter(def());
    const onPermissionRequest = vi.fn(async (): Promise<PermissionResponse> => ({ behavior: 'deny', message: 'no' }));
    const memoryOperations = { list: () => [], read: () => null, write: () => {}, delete: () => false, search: async () => ({ words: [], hits: [], total: 0 }) };
    const handle = await adapter.start(config({ attachmentsDir, memoryOperations, onPermissionRequest }));
    await until(handle, 'system_init');
    for (const ask of ['ask-for grove-memory_memory_write', `ask-for read ${path.join(attachmentsDir, 'a.pdf')}`]) {
      handle.sendMessage({ text: ask });
      const turn = await until(handle, 'result');
      expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === 'p1'), ask).toMatchObject({ isError: false });
    }
    expect(onPermissionRequest).not.toHaveBeenCalled();
    // Another server's tool still asks.
    handle.sendMessage({ text: 'ask-for notes_memory_write' });
    await until(handle, 'result');
    expect(onPermissionRequest).toHaveBeenCalledTimes(1);
    handle.close();
  });

  describe('an agent that asks to read the files of a prompt itself (Gemini CLI)', () => {
    const attachmentsDir = path.join(os.tmpdir(), 'grove-attachments-s1');
    const saved = path.join(attachmentsDir, 'q3 report.pdf');
    const file = (p: string) => ({ name: path.basename(p), mediaType: 'application/pdf', path: p, size: 3 });
    async function open(overrides: Partial<AdapterConfig> = {}, behavior: 'allow' | 'deny' = 'deny') {
      const asked: PermissionRequest[] = [];
      const handle = await new AcpAdapter({ ...def(), plainFileLinks: true, promptFile: geminiPromptFile }).start(config({
        attachmentsDir,
        onPermissionRequest: async (req) => {
          asked.push(req);
          return behavior === 'allow' ? { behavior, updatedInput: {} } : { behavior, message: 'no' };
        },
        ...overrides,
      }));
      await until(handle, 'system_init');
      const turn = async (text: string, files: string[]) => {
        handle.sendMessage({ text, files: files.map(file) });
        const events = await until(handle, 'result');
        return {
          reply: (events.findLast((e) => e.type === 'assistant_text') as { text: string }).text,
          rows: events.filter((e) => e.type === 'assistant_tool_use').map((e) => e.toolView?.path),
          ends: events.filter((e) => e.type === 'tool_result').map((e) => e.isError),
        };
      };
      return { handle, asked, turn };
    }

    it('gets the attached ones without asking, each with a row that ends', async () => {
      const { handle, asked, turn } = await open();
      const second = path.join(attachmentsDir, 'b.pdf');
      expect(await turn('read-links', [saved, second])).toEqual({ reply: 'proceed_once,proceed_once', rows: [saved, second], ends: [false, false] });
      expect(asked).toEqual([]);
      handle.close();
    });

    it('is refused one that a deny rule covers', async () => {
      const { handle, asked, turn } = await open({ toolDenyRules: [{ pattern: 'Read(**/*.pdf)' }] });
      expect(await turn('read-links', [saved])).toEqual({ reply: 'cancel', rows: [saved], ends: [true] });
      expect(asked).toEqual([]);
      handle.close();
    });

    it.each(['allow', 'deny'] as const)('asks about one from another folder, with its path (%s)', async (behavior) => {
      const { handle, asked, turn } = await open({}, behavior);
      const other = path.join(attachmentsDir, '..', 'grove-other', 'a.pdf');
      expect(await turn('read-links', [other])).toEqual({ reply: behavior === 'allow' ? 'proceed_once' : 'cancel', rows: [other], ends: [behavior === 'deny'] });
      expect(asked).toMatchObject([{ toolView: { kind: 'read', path: other } }]);
      handle.close();
    });

    it("doesn't take that request for the start of an answer", async () => {
      const { handle } = await open();
      handle.sendMessage({ text: 'read-links limit', files: [file(saved)] });
      expect((await until(handle, 'result')).at(-1)).toMatchObject({ isError: true, promptDropped: true });
      handle.close();
    });

    it('asks about a request that only looks like one', async () => {
      const { handle, asked, turn } = await open();
      const id = `resolve-prompt-${saved}-${crypto.randomUUID()}`;
      const ask = { toolCallId: id, kind: 'read', title: `Allow access to absolute path: ${saved}`, locations: [] };
      // The prompt links no file; the model has begun; the call came first.
      for (const [steps, files] of [
        [[{ ask }], []], [[{ show: { toolCallId: 'x', kind: 'other', title: 'x' } }, { ask }], [saved]], [[{ show: ask }, { ask }], [saved]],
      ] as const) {
        asked.length = 0;
        await turn(`steps ${JSON.stringify(steps)}`, [...files]);
        expect(asked, JSON.stringify(steps)).toHaveLength(1);
      }
      handle.close();
    });
  });

  it('asks about a command the agent only titled, whatever the shell rules say', async () => {
    const adapter = new AcpAdapter(def());
    const asked: PermissionRequest[] = [];
    const handle = await adapter.start(config({
      toolAllowRules: [{ pattern: 'shell(npm test*)' }],
      onPermissionRequest: async (req) => {
        asked.push(req);
        return { behavior: 'deny', message: 'no' };
      },
    }));
    await until(handle, 'system_init');
    handle.sendMessage({ text: 'titled-exec' });
    const turn = await until(handle, 'result');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ toolName: 'execute', toolCategory: 'bash', toolView: { kind: 'other', summary: 'npm test' } });
    expect(turn.find((e) => e.type === 'tool_result' && e.toolUseId === 'e1')).toMatchObject({ isError: true });
    handle.close();
  });

  it('checks Gemini CLI\'s commands against the rules, from the title it sends them in', async () => {
    const { readCall } = ACP_PRESETS.find((p) => p.id === 'gemini-cli')!;
    /** Whether the user was asked, and what came of it. */
    const here = `titled-exec npm test in [current working directory ${cwd}] (Run the tests)`;
    const run = async (version: string, overrides: Partial<AdapterConfig>, text = here) => {
      const onPermissionRequest = vi.fn(async (_req: PermissionRequest): Promise<PermissionResponse> => ({ behavior: 'deny', message: 'no' }));
      const agent = { ...def(), readCall, env: { FAKE_ACP_SCENARIO: 'default', FAKE_ACP_VERSION: version } };
      const handle = await new AcpAdapter(agent).start(config({ onPermissionRequest, ...overrides }));
      await until(handle, 'system_init');
      handle.sendMessage({ text });
      const result = (await until(handle, 'result')).find((e) => e.type === 'tool_result') as { isError: boolean };
      handle.close();
      folders.push(...onPermissionRequest.mock.calls.map(([req]) => req.toolView?.otherFolder));
      return { asked: onPermissionRequest.mock.calls.length, ran: !result.isError };
    };
    const folders: Array<string | undefined> = [];
    const allow = { toolAllowRules: [{ pattern: 'shell(npm test)' }] };
    expect(await run('0.74.1', allow)).toEqual({ asked: 0, ran: true });
    expect(await run('0.74.1', { toolDenyRules: [{ pattern: 'shell(npm *)' }] })).toEqual({ asked: 0, ran: false });
    // One that may cut or describe it proves nothing.
    expect(await run('0.30.0', allow)).toEqual({ asked: 1, ran: false });

    // In another folder, or one it doesn't name, it may do something else:
    // the user is asked, and told where. A deny rule still counts, and so
    // does an allow rule for every command.
    folders.length = 0;
    for (const text of ['titled-exec npm test in [in sub] (Run the tests)', 'titled-exec']) {
      expect(await run('0.74.1', allow, text)).toEqual({ asked: 1, ran: false });
      expect(await run('0.74.1', { toolDenyRules: [{ pattern: 'shell(npm *)' }] }, text)).toEqual({ asked: 0, ran: false });
      expect(await run('0.74.1', { toolAllowRules: [{ pattern: 'shell' }] }, text)).toEqual({ asked: 0, ran: true });
    }
    expect(folders).toEqual(['sub', '']);
  });

  it('asks about a command when the agent has not said where it runs, whichever comes first', async () => {
    const run = async (text: string, requestOmitsFolder?: true) => {
      const onPermissionRequest = vi.fn(async (_req: PermissionRequest): Promise<PermissionResponse> => ({ behavior: 'deny', message: 'no' }));
      const handle = await new AcpAdapter({ ...def(), requestOmitsFolder }).start(config({ onPermissionRequest, toolAllowRules: [{ pattern: 'shell(git status)' }] }));
      await until(handle, 'system_init');
      handle.sendMessage({ text });
      await until(handle, 'result');
      handle.close();
      return onPermissionRequest.mock.calls.map(([req]) => req.toolView);
    };
    expect(ACP_PRESETS.find((p) => p.id === 'opencode')?.requestOmitsFolder).toBe(true);
    for (const when of ['before', 'after']) {
      expect(await run(`bare-ask ${when}`, true)).toEqual([]);
      expect(await run(`bare-ask ${when} sub`, true)).toEqual([expect.objectContaining({ command: 'git status', otherFolder: 'sub' })]);
    }
    expect(await run('bare-ask never', true)).toEqual([expect.objectContaining({ command: 'git status', otherFolder: '' })]);
    // Any other agent: what its call named counts, and nothing said is no reason to ask.
    expect(await run('bare-ask before sub')).toEqual([expect.objectContaining({ otherFolder: 'sub' })]);
    expect(await run('bare-ask never')).toEqual([]);
  });

  it('takes the install command from the ACP Registry, and context sizes from models.dev', async () => {
    const missing = path.join(cwd, 'no-such-agent.exe');
    const listed: AcpAgentDefinition = { ...def(), command: missing, registryId: 'fake', modelProvider: 'fakeco', installCommand: 'npm install -g fake-old' };
    expect((await new AcpAdapter(listed).checkPrerequisites()).installCommand).toBe('npm install -g fake-old');
    registry.set('fake', { id: 'fake', name: 'Fake', version: '2.0.0', distribution: { npx: { package: 'fake-agent@2.0.0', args: ['--acp'] } } });
    expect((await new AcpAdapter(listed).checkPrerequisites()).installCommand).toMatchObject({ cmd: 'npm install -g fake-agent@2.0.0' });

    catalog.set('fake-acp', [{ models: [{ id: 'm1', label: 'Model 1' }, { id: 'm2', label: 'Model 2' }], controls: [] }]);
    models.set('fakeco:m1', { context: 1_000_000 });
    expect(new AcpAdapter(listed).getModels()).toEqual([
      { id: 'm1', label: 'Model 1', contextWindow: 1_000_000 },
      { id: 'm2', label: 'Model 2' },
    ]);
  });

  it('looks in folders added to PATH since, once a check has not found the program', async () => {
    const name = 'grove-just-installed-agent';
    const before = process.env.PATH;
    refreshPath.mockImplementation(() => {
      process.env.PATH = `${before}${path.delimiter}${cwd}`;
      return Promise.resolve(true);
    });
    try {
      const adapter = new AcpAdapter({ ...def(), command: name });
      expect((await adapter.checkPrerequisites()).available).toBe(false);
      expect(refreshPath).not.toHaveBeenCalled();
      fs.writeFileSync(path.join(cwd, process.platform === 'win32' ? `${name}.cmd` : name), '', { mode: 0o755 });
      expect((await adapter.checkPrerequisites()).available).toBe(true);
      expect(refreshPath).toHaveBeenCalledTimes(1);
    } finally {
      process.env.PATH = before;
      refreshPath.mockReset().mockResolvedValue(false);
    }
  }, SPAWNS_TIMEOUT_MS);

  it('finds an agent given by full path', async () => {
    const adapter = new AcpAdapter({ ...def(), command: process.execPath });
    // Signing in only shows when a session starts.
    expect(await adapter.checkPrerequisites()).toMatchObject({ available: true, path: process.execPath, authenticated: true, authUnchecked: true });
    const missing = new AcpAdapter({ ...def(), command: path.join(cwd, 'no-such-agent.exe') });
    expect((await missing.checkPrerequisites()).available).toBe(false);
  });

  it('generates one-off text with tool requests turned down', async () => {
    const adapter = new AcpAdapter(def());
    const text = await adapter.generateText('You write commit messages.', 'diff here', { cwd, model: 'm2' });
    expect(text).toBe('Fix the thing (no, m2)');
  });

  it('says once when the agent is up, before the reply', async () => {
    const adapter = new AcpAdapter(def());
    const onStarted = vi.fn();
    const text = adapter.generateText('You write commit messages.', 'diff here', { cwd, onStarted });
    await expect(text).resolves.toBe('Fix the thing (no, m1)');
    expect(onStarted).toHaveBeenCalledTimes(1);
  });

  it('names the model the reply comes from: the one asked for once switched, else its own', async () => {
    const adapter = new AcpAdapter(def());
    const switched = vi.fn();
    await adapter.generateText('sys', 'diff here', { cwd, model: 'm2', onModel: switched });
    expect(switched).toHaveBeenCalledWith('m2');

    const unknown = vi.fn();
    await adapter.generateText('sys', 'diff here', { cwd, model: 'not-offered', onModel: unknown });
    expect(unknown).toHaveBeenCalledWith('m1');
  });

  it("gives up on the reply after the caller's time limit, not its own", async () => {
    const adapter = new AcpAdapter(def());
    await expect(adapter.generateText('sys', 'wait', { cwd, timeoutMs: 300 })).rejects.toThrow('Fake Agent background request timed out');
  });

  it.each([
    ['refusal', 'refused to answer'],
    ['max_tokens', 'hit its output token limit'],
    ['max_turn_requests', 'hit its limit of model requests'],
    ['cancelled', 'stopped before'],
  ])('takes no answer from a background request that ended with %s', async (stopReason, why) => {
    const adapter = new AcpAdapter(def());
    await expect(adapter.generateText('sys', `stop ${stopReason}`, { cwd })).rejects.toThrow(`Fake Agent ${why}`);
  });

  it('logs what each one-off used, or that the agent said nothing of it', async () => {
    const { logger } = await import('../../logger.js');
    const lines = () => vi.mocked(logger.info).mock.calls.map(([l]) => String(l)).filter((l) => l.startsWith('[token-usage] background'));
    vi.mocked(logger.info).mockClear();
    const adapter = new AcpAdapter(def());
    await adapter.generateText('sys', 'cost', { cwd, purpose: 'commit message' });
    // One input count, with no cache split: none is made up.
    expect(lines()).toEqual([expect.stringMatching(/^\[token-usage\] background commit message on m1: 900 input tokens, 40 output, [\d.]+ s\. Grove's prompt: 9 characters/)]);

    vi.mocked(logger.info).mockClear();
    await adapter.generateText('sys', 'diff here', { cwd, purpose: 'branch name' });
    expect(lines()).toEqual([expect.stringMatching(/^\[token-usage\] background branch name: no token counts \(Fake Agent reported no usage\)/)]);

    vi.mocked(logger.info).mockClear();
    await expect(adapter.generateText('sys', 'wait', { cwd, timeoutMs: 300, purpose: 'thread goal' })).rejects.toThrow('timed out');
    expect(lines()).toEqual([expect.stringMatching(/^\[token-usage\] background thread goal: no token counts \(failed or stopped before its reply\)/)]);
  });

  it('starts the session before the message, and ends an unused one when closed', async () => {
    const adapter = new AcpAdapter(def());
    const prepared = adapter.prepareText('You write commit messages.', { cwd, model: 'm2' });
    await expect(prepared.send('diff here')).resolves.toBe('Fix the thing (no, m2)');
    await expect(prepared.send('again')).rejects.toThrow('already sent or closed');

    const unused = adapter.prepareText('sys', { cwd });
    unused.close();
    await expect(unused.send('late')).rejects.toThrow('already sent or closed');
  });

  describe('an API key saved in Grove and per-process settings', () => {
    const keyed = (): AcpAgentDefinition => ({
      ...def(),
      apiKey: { envVar: 'FAKE_KEY_VAR', label: 'Fake key', helpUrl: 'https://example.com' },
      spawnEnv: (env, { savedKey }) => ({ FAKE_SPAWN: `${savedKey ? 'saved' : 'not saved'}:${env.FAKE_KEY_VAR ?? 'none'}` }),
    });

    it('reach the agent, the saved key over an inherited one, in conversations and background tasks', async () => {
      savedKeys.set('fake-acp', 'k-saved');
      vi.stubEnv('FAKE_KEY_VAR', 'k-inherited');
      try {
        const adapter = new AcpAdapter(keyed());
        expect(adapter.apiKey).toMatchObject({ envVar: 'FAKE_KEY_VAR' });
        const handle = await adapter.start(config());
        await until(handle, 'system_init');
        handle.sendMessage({ text: 'env' });
        const text = (await until(handle, 'result')).find((e) => e.type === 'assistant_text');
        expect(JSON.parse((text as { text: string }).text)).toEqual({ key: 'k-saved', spawn: 'saved:k-saved' });
        handle.close();

        expect(JSON.parse(await adapter.generateText('sys', 'env', { cwd }))).toEqual({ key: 'k-saved', spawn: 'saved:k-saved' });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('leave an inherited key alone when none is saved', async () => {
      vi.stubEnv('FAKE_KEY_VAR', 'k-inherited');
      try {
        const text = await new AcpAdapter(keyed()).generateText('sys', 'env', { cwd });
        expect(JSON.parse(text)).toEqual({ key: 'k-inherited', spawn: 'not saved:k-inherited' });
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  describe("the variables of a user's own agent", () => {
    const own = (sealed: string): AcpAgentDefinition => ({ ...def(), sealedEnv: { FAKE_KEY_VAR: sealed } });

    it('reach it decrypted, over ones from Grove\'s own environment', async () => {
      vi.stubEnv('FAKE_KEY_VAR', 'k-inherited');
      try {
        expect(JSON.parse(await new AcpAdapter(own('enc:k-own')).generateText('sys', 'env', { cwd }))).toMatchObject({ key: 'k-own' });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('win over the ones a thread sets, such as its git identity', async () => {
      const handle = await new AcpAdapter(own('enc:k-own')).start(config({ extraEnv: { FAKE_KEY_VAR: 'k-thread' } }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'env' });
      const text = (await until(handle, 'result')).find((e) => e.type === 'assistant_text');
      expect(JSON.parse((text as { text: string }).text)).toMatchObject({ key: 'k-own' });
      handle.close();
    });

    it('find its program on the PATH the user gave it, as its start does', async () => {
      const name = 'grove-own-path-agent';
      fs.writeFileSync(path.join(cwd, process.platform === 'win32' ? `${name}.cmd` : name), '', { mode: 0o755 });
      const agent = { ...def(), command: name };
      expect((await new AcpAdapter(agent).checkPrerequisites()).available).toBe(false);
      const withPath = new AcpAdapter({ ...agent, sealedEnv: { PATH: `enc:${cwd}${path.delimiter}${process.env.PATH}` } });
      expect(await withPath.checkPrerequisites()).toMatchObject({ available: true, path: expect.stringContaining(name) });
    }, SPAWNS_TIMEOUT_MS);

    it('stop the start, saying which, when one can\'t be read', async () => {
      const handle = await new AcpAdapter(own('lost')).start(config());
      const events = await until(handle, 'error');
      expect(JSON.stringify(events.at(-1))).toContain("Fake Agent can't start: the value saved for FAKE_KEY_VAR can't be read");
      handle.close();
    });
  });

  describe('an agent that edits and runs commands without asking', () => {
    const warnings = (events: AdapterEvent[]) =>
      events.filter((e): e is Extract<AdapterEvent, { type: 'status' }> => e.type === 'status' && /without asking/.test(e.message));

    it('warns once, naming the mode its edits and commands went past', async () => {
      const asked: PermissionRequest[] = [];
      const handle = await adapter().start(config({ onPermissionRequest: async (req) => { asked.push(req); return { behavior: 'allow', updatedInput: {} }; } }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'unasked' });
      const turn = await until(handle, 'result');
      handle.sendMessage({ text: 'unasked' });
      const second = await until(handle, 'result');

      expect(asked).toHaveLength(0);
      expect(warnings([...turn, ...second])).toHaveLength(1);
      expect(warnings(turn)[0].message).toContain('Fake Agent ran "b.txt" without asking, so the Ask mode and your tool rules don\'t apply');
      handle.close();
    });

    it('says when a deny rule did not stop it', async () => {
      const handle = await adapter().start(config({ permissionMode: 'acceptEdits', toolDenyRules: [{ pattern: 'shell(rm *)' }] }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'unasked' });
      const [warning] = warnings(await until(handle, 'result'));
      // The edit inside the worktree is what Edit mode allows; the command is the one.
      expect(warning.message).toContain('ran "rm -rf build" without asking, though one of your tool rules denies it');
      handle.close();
    });

    it('says when the conversation doesn\'t allow the tool', async () => {
      const handle = await adapter().start(config({ allowedTools: new Set(['read']) }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'unasked' });
      const [warning] = warnings(await until(handle, 'result'));
      expect(warning.message).toContain('ran "b.txt" without asking, though this thread doesn\'t allow that tool');
      handle.close();
    });

    it('doesn\'t count calls replayed from an earlier conversation', async () => {
      const handle = await adapter().start(config({ resumeSessionId: 'old-session' }));
      expect(warnings(await until(handle, 'system_init'))).toHaveLength(0);
      handle.sendMessage({ text: 'unasked' });
      const [warning, ...more] = warnings(await until(handle, 'result'));
      expect(more).toHaveLength(0);
      expect(warning.message).toContain('ran "b.txt" without asking');
      handle.close();
    });

    it('stays quiet about a read-only command in Read-safe mode, which would have allowed it', async () => {
      for (const [permissionMode, expected] of [['readSafe', 0], ['default', 1]] as const) {
        const handle = await adapter().start(config({ permissionMode }));
        await until(handle, 'system_init');
        handle.sendMessage({ text: 'unasked-read' });
        expect(warnings(await until(handle, 'result'))).toHaveLength(expected);
        handle.close();
      }
    });

    it('stays quiet when Grove would have allowed everything it did', async () => {
      const handle = await adapter().start(config({ permissionMode: 'acceptEdits', toolAllowRules: [{ pattern: 'shell' }] }));
      await until(handle, 'system_init');
      handle.sendMessage({ text: 'unasked' });
      expect(warnings(await until(handle, 'result'))).toHaveLength(0);
      handle.close();
    });

    const adapter = () => new AcpAdapter(def());
  });
});

describe('onAgentEnd', () => {
  /** How a hosted agent program ended, as onAgentEnd reports it. Driven by
   *  the host's events, so it reads the same on every OS (Windows has no
   *  POSIX signals: a killed process there just exits with a code). */
  function ended(events: Array<{ type: 'exit'; code: number | null; signal: string | null } | { type: 'error'; message: string }>) {
    const proc = new HostedProcess('agent');
    const seen: Array<[number | undefined, string | undefined]> = [];
    onAgentEnd(proc, (code, failure) => seen.push([code, failure]));
    for (const e of events) {
      if (e.type === 'exit') proc.receive({ type: 'exit', id: 1, code: e.code, signal: e.signal });
      else proc.receive({ type: 'error', id: 1, error: { name: 'Error', message: e.message } });
    }
    proc.receive({ type: 'close', id: 1 });
    return seen;
  }

  it('reports the exit code, once', () => {
    expect(ended([{ type: 'exit', code: 1, signal: null }])).toEqual([[1, undefined]]);
  });

  it('says when the agent was stopped by a signal, not just that it exited', () => {
    expect(ended([{ type: 'exit', code: null, signal: 'SIGKILL' }])).toEqual([[undefined, 'was stopped (SIGKILL)']]);
  });

  it('waits only so long for the output of an agent that has exited, as what it left running can hold it open', () => {
    vi.useFakeTimers();
    try {
      const proc = new HostedProcess('agent');
      const onEnd = vi.fn();
      onAgentEnd(proc, onEnd);
      proc.receive({ type: 'exit', id: 1, code: 3, signal: null });
      vi.advanceTimersByTime(EXIT_OUTPUT_MS - 1);
      expect(onEnd).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onEnd.mock.calls).toEqual([[3, undefined]]);
      proc.receive({ type: 'close', id: 1 });
      expect(onEnd).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says why the program never started', () => {
    expect(ended([{ type: 'error', message: 'spawn gemini ENOENT' }])).toEqual([[undefined, 'spawn gemini ENOENT']]);
  });
});

describe('AcpAdapter folders outside the project', () => {
  async function rootsSeen(scenario: string, overrides: Partial<AdapterConfig>): Promise<{ roots: unknown; warnings: string[] }> {
    const handle = await new AcpAdapter(def(scenario)).start(config(overrides));
    const started = await until(handle, 'system_init');
    handle.sendMessage({ text: 'roots' });
    const seen = await until(handle, 'result');
    handle.close();
    const text = seen.find((e) => e.type === 'assistant_text') as { text: string };
    const warnings = started.flatMap((e) => (e.type === 'status' && e.level === 'warning' && e.message ? [e.message] : []));
    return { roots: JSON.parse(text.text), warnings };
  }

  it('sends them to an agent that advertises them, on a new session and on reopening one', async () => {
    const dirs = [path.join(os.tmpdir(), 'linked-b'), path.join(os.tmpdir(), 'shared')];
    expect(await rootsSeen('roots', { additionalDirectories: dirs })).toEqual({ roots: dirs, warnings: [] });
    // session/load: the list replaces the session's earlier one.
    expect((await rootsSeen('roots', { additionalDirectories: dirs, resumeSessionId: 'old-session' })).roots).toEqual(dirs);
    // None to send: no field.
    expect((await rootsSeen('roots', { additionalDirectories: [] })).roots).toBeNull();
  });

  it("sends none to an agent that doesn't advertise them, and says it may not edit them", async () => {
    const { roots, warnings } = await rootsSeen('default', { additionalDirectories: [path.join(os.tmpdir(), 'linked-b')] });
    expect(roots).toBeNull();
    expect(warnings).toEqual(["Fake Agent didn't say it can use folders outside the project, so it may not be able to edit linked-b."]);
    expect((await rootsSeen('default', {})).warnings).toEqual([]);
  });

  it("names a linked worktree by its project, and says it once, not on each restart", async () => {
    const wt = path.join(os.tmpdir(), 'wt', 'a3f9c2e1', 's-thread');
    const overrides = { additionalDirectories: [wt], folderNames: { [wt]: 'billing' } };
    expect((await rootsSeen('default', overrides)).warnings).toEqual(["Fake Agent didn't say it can use folders outside the project, so it may not be able to edit billing."]);
    expect((await rootsSeen('default', overrides)).warnings).toEqual([]);
    // Another folder since: said again.
    const more = { additionalDirectories: [wt, path.join(os.tmpdir(), 'shared')], folderNames: { [wt]: 'billing' } };
    expect((await rootsSeen('default', more)).warnings).toEqual(["Fake Agent didn't say it can use folders outside the project, so it may not be able to edit billing, shared."]);
  });
});
