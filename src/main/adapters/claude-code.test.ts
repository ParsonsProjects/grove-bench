import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import nodeFs from 'node:fs';
import nodeOs from 'node:os';
import path from 'node:path';
import { transformMessage, isPathInside, ClaudeCodeAdapter, supportsLargeContext, CONTEXT_1M_BETA, THINKING_LEVEL_TOKENS, thinkingConfigFor, parseMcpListOutput, mcpServerManager, claudeMcpOrigin, mcpToolServerKey, mcpContextCostByServer, toMcpElicitationRequest, withMcpjsonApproval, mcpjsonApprovalsFrom, withoutLegacyDenyRules, buildMcpAddArgs, mcpAddFailure, quoteArg, validatePluginId, validateConfigScope, claudeControlsFor, supportsFastMode, supportsAutoMode, claudeModelCaps, effortFor, reasoningOptionsFor, toSdkPermissionMode, fromSdkSyncMode, stripAnsi, mapClaudeUsage, thinkingDisplayFor, TEXT_GENERATION_OPTIONS, textGenerationEnv, textReasoningOptions, collectGeneratedText, watchStart, textCallUsageOf, logTextUsage, contextBreakdownOf, missingConversationError, userMessageContent, sandboxDecision, DEFAULT_EFFORT, type LearnedModel } from './claude-code.js';
import type { AgentEvent } from '../../shared/types.js';
import { RunningCost, RunningModels, RunningTokens } from './running-cost.js';
import { limitHook, TURN_STOPPED_REASON, titleListOptions, titleFromSessions } from './claude-code.js';
import type { MessageFile } from './types.js';
import type { HookInput, SDKMessage } from '@anthropic-ai/claude-agent-sdk';

// ─── isPathInside (sandbox allowWrite containment) ───

describe('isPathInside()', () => {
  const root = path.resolve('/repo/src');

  it('accepts a nested child path', () => {
    expect(isPathInside(root, path.join(root, 'a', 'b.ts'))).toBe(true);
  });

  it('accepts the directory itself', () => {
    expect(isPathInside(root, root)).toBe(true);
  });

  it('rejects a sibling that shares a name prefix (the startsWith bug)', () => {
    expect(isPathInside(root, path.resolve('/repo/src-secret/x.ts'))).toBe(false);
  });

  it('rejects a sibling directory', () => {
    expect(isPathInside(root, path.resolve('/repo/other.ts'))).toBe(false);
  });

  it('rejects parent-directory traversal', () => {
    expect(isPathInside(root, path.join(root, '..', '..', 'etc', 'passwd'))).toBe(false);
  });
});

// ─── Session controls ───

/** Models as the SDK describes them (modelsFromSdk), for the controls. */
const learnedModel = (id: string, caps: Partial<LearnedModel>): LearnedModel => ({
  id, label: id, effortLevels: [], adaptiveThinking: false, fastMode: false, autoMode: false, ...caps,
});
const OPUS_5_5 = learnedModel('claude-opus-5-5', { effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], adaptiveThinking: true, fastMode: true, autoMode: true });
const OPUS_4_6 = learnedModel('claude-opus-4-6', { effortLevels: ['low', 'medium', 'high', 'max'], adaptiveThinking: true, autoMode: true });
const HAIKU = learnedModel('claude-haiku-4-5-20251001', {});
const OPUS_5 = learnedModel('claude-opus-5', { effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], adaptiveThinking: true, autoMode: true });
const adaptive = (id: string) => learnedModel(id, { effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], adaptiveThinking: true });

describe('getControls()', () => {
  const adapter = new ClaudeCodeAdapter();
  const ids = (model: string | null) => adapter.getControls(model).map((d) => d.id);

  it('declares mode, effort, thinking, and speed for an unset model', () => {
    expect(ids(null)).toEqual(['permissionMode', 'effort', 'thinking', 'speed']);
    expect(adapter.getControls(null)).toEqual(claudeControlsFor(null));
  });

  it('offers every Grove permission mode in the status-bar order', () => {
    const mode = claudeControlsFor('claude-opus-5', OPUS_5).find((d) => d.id === 'permissionMode')!;
    expect(mode.options.map((o) => o.value)).toEqual(['default', 'plan', 'acceptEdits', 'auto', 'readSafe']);
    expect(mode.default).toBe('default');
    // Grove's own mode is grouped so the UI divides it from Claude's modes.
    expect(mode.options.map((o) => o.group)).toEqual([undefined, undefined, undefined, undefined, 'Grove Bench']);
  });

  it('drops native auto mode where the SDK says the model lacks it', () => {
    const haiku = claudeControlsFor('claude-haiku-4-5-20251001', HAIKU).find((d) => d.id === 'permissionMode')!;
    expect(haiku.options.map((o) => o.value)).toEqual(['default', 'plan', 'acceptEdits', 'readSafe']);
    expect(haiku.options.at(-1)?.group).toBe('Grove Bench');
    expect(supportsAutoMode('claude-haiku-4-5-20251001', HAIKU)).toBe(false);
    expect(supportsAutoMode('claude-opus-4-6', OPUS_4_6)).toBe(true);
    // With no model picked it is offered; a model the SDK hasn't described
    // doesn't get it.
    expect(supportsAutoMode(null)).toBe(true);
    expect(supportsAutoMode('claude-haiku-4-5-20251001')).toBe(false);
  });

  it('offers Thinking as On/Off on adaptive models and fixed budgets where the SDK says there is no adaptive thinking', () => {
    const opus = claudeControlsFor('claude-opus-5', OPUS_5).find((d) => d.id === 'thinking')!;
    expect(opus.options.map((o) => o.value)).toEqual(['off', 'adaptive']);
    expect(opus.default).toBe('adaptive');

    const haiku = claudeControlsFor('claude-haiku-4-5-20251001', HAIKU).find((d) => d.id === 'thinking')!;
    expect(haiku.options.map((o) => o.value)).toEqual(['off', 'low', 'medium', 'high']);
    expect(haiku.default).toBe('high');
  });

  it('has no Thinking control on models that reject disabled thinking', () => {
    for (const model of ['claude-opus-5-5', 'claude-opus-5-6', 'claude-fable-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-sonnet-5-6']) {
      expect(claudeControlsFor(model, adaptive(model)).map((d) => d.id), model).not.toContain('thinking');
      expect(claudeModelCaps(model, adaptive(model)).thinkingOff, model).toBe(false);
    }
  });

  it("offers nothing for a model the SDK hasn't described, and sends nothing for it", () => {
    // A thread on a Haiku the SDK never listed here: no adaptive thinking,
    // effort, fast or auto mode guessed for it.
    expect(ids('claude-haiku-4-5-20251001')).toEqual(['permissionMode']);
    expect(adapter.getControls('claude-haiku-4-5-20251001')[0].options.map((o) => o.value)).not.toContain('auto');
    expect(reasoningOptionsFor('claude-haiku-4-5-20251001', { thinking: 'low', effort: 'high' }))
      .toEqual({ thinking: null, effort: undefined });
  });

  it('offers Default, then the effort levels the SDK reports, or every level before it has', () => {
    const effort = (model: string, learned?: LearnedModel) => claudeControlsFor(model, learned).find((d) => d.id === 'effort');
    expect(effort('claude-opus-5-5', OPUS_5_5)).toMatchObject({ default: DEFAULT_EFFORT });
    expect(effort('claude-opus-5-5', OPUS_5_5)!.options.map((o) => o.value)).toEqual([DEFAULT_EFFORT, 'low', 'medium', 'high', 'xhigh', 'max']);
    // No model picked: every level.
    expect(claudeControlsFor(null).find((d) => d.id === 'effort')!.options.map((o) => o.value)).toEqual([DEFAULT_EFFORT, 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(effort('claude-opus-4-6', OPUS_4_6)!.options.map((o) => o.value)).toEqual([DEFAULT_EFFORT, 'low', 'medium', 'high', 'max']);
    expect(effort('claude-haiku-4-5-20251001', HAIKU)).toBeUndefined();
  });

  it('matches dated ids by longest prefix so Opus 5.5 never reads as Opus 5', () => {
    expect(claudeModelCaps('claude-opus-5-5-20260901', OPUS_5_5).thinkingOff).toBe(false);
    expect(claudeModelCaps('claude-opus-5-20260801', OPUS_5).thinkingOff).toBe(true);
    expect(claudeModelCaps(null).thinkingOff).toBe(true);
    // Through the adapter's own lookup, with models that differ, so a lookup
    // that picked the wrong row (or none) fails.
    const opus5 = learnedModel('claude-opus-5', { effortLevels: ['low', 'medium', 'high'], adaptiveThinking: true });
    const listed = new ClaudeCodeAdapter({ load: () => [opus5, OPUS_5_5, HAIKU], save: () => {} });
    const controls = (model: string) => listed.getControls(model);
    const levels = (model: string) => controls(model).find((d) => d.id === 'effort')?.options.map((o) => o.value);
    expect(levels('claude-opus-5-5-20260901')).toEqual([DEFAULT_EFFORT, 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(levels('claude-opus-5-20260801')).toEqual([DEFAULT_EFFORT, 'low', 'medium', 'high']);
    // Haiku's row: fixed thinking budgets, where an unmatched id gets none.
    expect(controls('claude-haiku-4-5-20251001').find((d) => d.id === 'thinking')?.options.map((o) => o.value))
      .toEqual(['off', 'low', 'medium', 'high']);
  });

  it('builds query-start thinking and effort from recorded controls', () => {
    expect(reasoningOptionsFor('claude-opus-5', { thinking: 'off', effort: 'low' }, OPUS_5))
      .toEqual({ thinking: { type: 'disabled' }, effort: 'low' });
    // Opus 5.5 can't turn thinking off: a carried-over 'off' is not sent, but
    // adaptive is, so the thinking display can be set.
    expect(reasoningOptionsFor('claude-opus-5-5', { thinking: 'off', effort: 'medium' }, OPUS_5_5))
      .toEqual({ thinking: { type: 'adaptive', display: 'summarized' }, effort: 'medium' });
    expect(reasoningOptionsFor('claude-fable-5', undefined, adaptive('claude-fable-5')))
      .toEqual({ thinking: { type: 'adaptive', display: 'summarized' }, effort: undefined });
    expect(reasoningOptionsFor('claude-haiku-4-5-20251001', { thinking: 'low', effort: 'high' }, HAIKU))
      .toEqual({ thinking: { type: 'enabled', budgetTokens: THINKING_LEVEL_TOKENS.low, display: 'summarized' }, effort: undefined });
    expect(reasoningOptionsFor('claude-opus-5', undefined, OPUS_5)).toEqual({ thinking: null, effort: undefined });
    expect(reasoningOptionsFor('claude-opus-5', { effort: DEFAULT_EFFORT }, OPUS_5)).toEqual({ thinking: null, effort: undefined });
  });

  it('asks for no thinking text when summaries are turned off', () => {
    expect(reasoningOptionsFor('claude-opus-5-5', {}, OPUS_5_5, 'omitted').thinking)
      .toEqual({ type: 'adaptive', display: 'omitted' });
    expect(reasoningOptionsFor('claude-opus-5', { thinking: 'adaptive' }, OPUS_5, 'omitted').thinking)
      .toEqual({ type: 'adaptive', display: 'omitted' });
    expect(reasoningOptionsFor('claude-opus-5', { thinking: 'off' }, OPUS_5, 'omitted').thinking)
      .toEqual({ type: 'disabled' });
  });

  it('only sends effort levels the model accepts, and none for Default', () => {
    expect(effortFor('claude-opus-5-5', 'max', OPUS_5_5)).toBe('max');
    expect(effortFor(null, 'max')).toBe('max');
    expect(effortFor('claude-opus-5-5', 'max')).toBeUndefined();
    expect(effortFor('claude-opus-4-6', 'xhigh', OPUS_4_6)).toBeUndefined();
    expect(effortFor('claude-haiku-4-5-20251001', 'high', HAIKU)).toBeUndefined();
    expect(effortFor('claude-opus-5', undefined, OPUS_5)).toBeUndefined();
    expect(effortFor('claude-opus-5', DEFAULT_EFFORT, OPUS_5)).toBeUndefined();
  });

  it('offers fast mode where the SDK says the model has it, and with no model picked', () => {
    expect(claudeControlsFor('claude-opus-5-5', OPUS_5_5).map((d) => d.id)).toContain('speed');
    expect(claudeControlsFor('claude-opus-4-6', OPUS_4_6).map((d) => d.id)).not.toContain('speed');
    expect(supportsFastMode('claude-opus-5-5', OPUS_5_5)).toBe(true);
    expect(supportsFastMode('claude-haiku-4-5-20251001', HAIKU)).toBe(false);
    expect(supportsFastMode(null)).toBe(true);
    expect(supportsFastMode('claude-opus-5-5')).toBe(false);
  });

  it('gives every option a badge label and a tone, and every default is a real option', () => {
    const cases: Array<[string | null, LearnedModel | undefined]> = [
      [null, undefined], ['claude-opus-5-5', undefined], ['claude-opus-5', OPUS_5],
      ['claude-opus-5-5', OPUS_5_5], ['claude-opus-4-6', OPUS_4_6], ['claude-haiku-4-5-20251001', HAIKU],
    ];
    for (const [model, learned] of cases) {
      for (const d of claudeControlsFor(model, learned)) {
        expect(d.options.length, `${model}/${d.id}`).toBeGreaterThan(1);
        expect(d.options.map((o) => o.value), `${model}/${d.id}`).toContain(d.default);
        for (const o of d.options) {
          expect(o.label, `${model}/${d.id}/${o.value}`).toBeTruthy();
          expect(o.tone, `${model}/${d.id}/${o.value}`).toBeTruthy();
        }
      }
    }
  });
});

// ─── Plan usage mapping ───

describe('mapClaudeUsage()', () => {
  const NOW = 1_800_000_000_000;

  it('reports unavailable (with the plan) when the SDK has no plan limits', () => {
    expect(mapClaudeUsage({ subscription_type: null, rate_limits_available: false, rate_limits: null }, NOW))
      .toEqual({ available: false, plan: null, windows: [], fetchedAt: NOW });
    expect(mapClaudeUsage(null, NOW)?.available).toBe(false);
  });

  it("gives nothing when a plan's figures can't be read, so the last ones stay", () => {
    expect(mapClaudeUsage({ subscription_type: 'max', rate_limits_available: true, rate_limits: null }, NOW)).toBeNull();
  });

  it('maps percent utilization to a fraction and ISO resets to epoch seconds', () => {
    const usage = mapClaudeUsage({
      subscription_type: 'max',
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 42, resets_at: '2027-01-01T10:00:00Z' },
        seven_day: { utilization: 18, resets_at: null },
      },
    }, NOW);

    expect(usage).toMatchObject({ available: true, plan: 'max', fetchedAt: NOW });
    expect(usage!.windows).toEqual([
      { id: 'five_hour', label: '5-hour', utilization: 0.42, resetsAt: Math.round(Date.parse('2027-01-01T10:00:00Z') / 1000) },
      { id: 'seven_day', label: 'Weekly', utilization: 0.18 },
    ]);
  });

  it('drops windows without a utilization, clamps to 0–1, and includes per-model and enabled extra usage', () => {
    const usage = mapClaudeUsage({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: null, resets_at: '2027-01-01T10:00:00Z' },
        seven_day_opus: { utilization: 130, resets_at: 'not a date' },
        model_scoped: [{ display_name: 'Fable', utilization: 5, resets_at: null }],
        extra_usage: { is_enabled: true, utilization: 12, resets_at: null },
      },
    }, NOW);

    expect(usage!.windows.map((w) => w.id)).toEqual(['seven_day_opus', 'model:Fable', 'extra_usage']);
    expect(usage!.windows[0]).toEqual({ id: 'seven_day_opus', label: 'Weekly · Opus', utilization: 1 });
    expect(usage!.windows[1].label).toBe('Weekly · Fable');
  });

  it('omits extra usage when it is not enabled', () => {
    const usage = mapClaudeUsage({
      rate_limits_available: true,
      rate_limits: { extra_usage: { is_enabled: false, utilization: 12, resets_at: null } },
    }, NOW);
    expect(usage!.windows).toEqual([]);
  });
});

// ─── 1M context beta gating ───

describe('THINKING_LEVEL_TOKENS', () => {
  it('disables thinking at off', () => {
    expect(THINKING_LEVEL_TOKENS.off).toBe(0);
  });

  it('uses the provider default (no limit) at high and adaptive', () => {
    expect(THINKING_LEVEL_TOKENS.high).toBeNull();
    expect(THINKING_LEVEL_TOKENS.adaptive).toBeNull();
  });

  it('scales budgets monotonically between levels', () => {
    expect(THINKING_LEVEL_TOKENS.low).toBeGreaterThan(0);
    expect(THINKING_LEVEL_TOKENS.medium).toBeGreaterThan(THINKING_LEVEL_TOKENS.low!);
  });
});

describe('thinkingConfigFor()', () => {
  it('returns null for high and unset so the provider default applies', () => {
    expect(thinkingConfigFor('high')).toBeNull();
    expect(thinkingConfigFor(null)).toBeNull();
    expect(thinkingConfigFor(undefined)).toBeNull();
  });

  it('maps adaptive to the adaptive thinking config with summaries shown', () => {
    expect(thinkingConfigFor('adaptive')).toEqual({ type: 'adaptive', display: 'summarized' });
  });

  it('maps off to disabled', () => {
    expect(thinkingConfigFor('off')).toEqual({ type: 'disabled' });
  });

  it('passes the display it is given', () => {
    expect(thinkingConfigFor('adaptive', 'omitted')).toEqual({ type: 'adaptive', display: 'omitted' });
    expect(thinkingConfigFor('low', 'omitted')).toEqual({ type: 'enabled', budgetTokens: THINKING_LEVEL_TOKENS.low, display: 'omitted' });
  });

  it('maps low/medium to fixed budgets', () => {
    expect(thinkingConfigFor('low')).toEqual({ type: 'enabled', budgetTokens: THINKING_LEVEL_TOKENS.low, display: 'summarized' });
    expect(thinkingConfigFor('medium')).toEqual({ type: 'enabled', budgetTokens: THINKING_LEVEL_TOKENS.medium, display: 'summarized' });
  });
});

describe('thinkingDisplayFor()', () => {
  it('shows summaries unless the setting is turned off', () => {
    expect(thinkingDisplayFor(true)).toBe('summarized');
    expect(thinkingDisplayFor(undefined)).toBe('summarized');
    expect(thinkingDisplayFor(false)).toBe('omitted');
  });
});

describe('parseMcpListOutput()', () => {
  it('parses connected http servers with transport annotations', () => {
    const out = 'Checking MCP server health…\n\nsentry: https://mcp.sentry.dev/mcp (HTTP) - ✔ Connected\n';
    expect(parseMcpListOutput(out)).toEqual([
      { name: 'sentry', target: 'https://mcp.sentry.dev/mcp', transport: 'HTTP', status: 'connected' },
    ]);
  });

  it('handles names containing colons and tags plugin servers', () => {
    const out = 'plugin:figma:figma: https://mcp.figma.com/mcp (HTTP) - ✔ Connected\n';
    expect(parseMcpListOutput(out)).toEqual([
      {
        name: 'plugin:figma:figma',
        target: 'https://mcp.figma.com/mcp',
        transport: 'HTTP',
        status: 'connected',
        managedBy: { label: 'figma plugin', hint: expect.stringMatching(/Plugins tab/) },
      },
    ]);
  });

  it('tags claude.ai connectors', () => {
    const out = 'claude.ai Gmail: https://mcp.example.com/gmail - ✔ Connected\n';
    expect(parseMcpListOutput(out)[0]).toMatchObject({ name: 'claude.ai Gmail', managedBy: { label: 'claude.ai' } });
  });

  it('maps auth, approval, and failure statuses', () => {
    // "Pending approval" is an unapproved .mcp.json server, not one still connecting
    const out = [
      'a: https://a.example/mcp - ! Needs authentication',
      'b: npx b-server - ⏸ Pending approval',
      'c: npx c-server - ✘ Failed to connect',
    ].join('\n');
    expect(parseMcpListOutput(out).map((s) => s.status)).toEqual(['needs-auth', 'needs-approval', 'failed']);
  });

  it('parses stdio servers without a transport annotation', () => {
    const out = 'my-server: npx -y my-mcp-server - ✔ Connected\n';
    expect(parseMcpListOutput(out)).toEqual([
      { name: 'my-server', target: 'npx -y my-mcp-server', status: 'connected' },
    ]);
  });

  it("finds the status after an argument or an error with a dash, and one that wasn't checked", () => {
    const out = [
      'a: true - x - ✘ Failed to connect — Connection closed - code 1',
      'b: true - x - - Not checked (folder not trusted; run `claude` here)',
      'c: https://c.example/mcp (HTTP) - Not checked',
    ].join('\n');
    expect(parseMcpListOutput(out)).toEqual([
      { name: 'a', target: 'true - x', status: 'failed' },
      { name: 'b', target: 'true - x', status: 'not-checked' },
      { name: 'c', target: 'https://c.example/mcp', transport: 'HTTP', status: 'not-checked' },
    ]);
  });

  it("reads the status from its label, not from the server's error after it", () => {
    const out = [
      'a: http://127.0.0.1:1/a (HTTP) - ✘ Failed to connect — HTTP 500: Error POSTing to endpoint: database disconnected',
      'b: auth0-mcp-server run - ✘ Failed to connect — ENOENT: Executable not found in $PATH: "auth0-mcp-server"',
      'c: http://127.0.0.1:1/c (HTTP) - ! Needs authentication — not connected',
      'd: node x - ✔ Connected — 2 tools disabled',
    ].join('\n');
    expect(parseMcpListOutput(out).map((s) => s.status)).toEqual(['failed', 'failed', 'needs-auth', 'connected']);
  });

  it("keeps a header in the command out of the server's name, and keys out of its command line", () => {
    const shown = (command: string) => parseMcpListOutput(`srv: ${command} - ✔ Connected`).map((s) => [s.name, s.target]);
    expect(shown('node x.mjs --header Authorization: Bearer tok123')).toEqual([['srv', 'node x.mjs --header Authorization: ***']]);
    expect(shown('npx mcp-remote https://a.example/mcp --header X-Team: blue -H X-Api-Key:k1 --debug')).toEqual([['srv', 'npx mcp-remote https://a.example/mcp --header X-Team: *** -H X-Api-Key:*** --debug']]);
    expect(shown('npx a --api-key k1 --token=k2 API_TOKEN=k3 --port 80')).toEqual([['srv', 'npx a --api-key *** --token=*** API_TOKEN=*** --port 80']]);
    expect(shown('npx a ghp_abc123 sk-ant-abc123 me/server-tools')).toEqual([['srv', 'npx a *** *** me/server-tools']]);
    expect(shown('https://me:pw@a.example/mcp?apiKey=k1&team=blue (HTTP)')).toEqual([['srv', 'https://***@a.example/mcp?apiKey=***&team=blue']]);
  });

  it('hides keys however a server is given them, and leaves what it runs to read', () => {
    const shown = (command: string) => parseMcpListOutput(`srv: ${command} - ✔ Connected`)[0].target;
    const run = 'npx -y @smithery/cli run brave --config';
    expect(shown(`${run} {"braveApiKey":"BSAabc 1\\"23","limit":5,"auth": null}`)).toBe(`${run} {"braveApiKey":***,"limit":5,"auth": ***}`);
    expect(shown(`${run} {\\"apiToken\\":\\"k1\\",\\"team\\":\\"blue\\"}`)).toBe(`${run} {\\"apiToken\\":***,\\"team\\":\\"blue\\"}`);
    // cmd.exe can take the quotes off.
    expect(shown(`${run} {braveApiKey:k1,team:blue}`)).toBe(`${run} {braveApiKey:***,team:blue}`);
    expect(shown(`${run} {"credentials":{"user":"me","pw":"k1"}}`)).toBe(`${run} {"credentials":***`);
    expect(shown('mssql.exe Server=tcp:x,1433;User ID=sa;Password=p 1;AccountKey=k2==;Encrypt=true')).toBe('mssql.exe Server=tcp:x,1433;User ID=sa;Password=***;AccountKey=***;Encrypt=true');
    expect(shown('mssql.exe Password=p 1;Server=x')).toBe('mssql.exe Password=***;Server=x');
    expect(shown(`${run} {"headers":{"Authorization":"Bearer k1"},"limit":5}`)).toBe(`${run} {"headers":{"Authorization":***},"limit":5}`);
    expect(shown('npx pg postgresql://u:p/s?s#1@db.example/app')).toBe('npx pg postgresql://***@db.example/app');
    expect(shown('npx pg https://u:p/ss@a.example/mcp')).toBe('npx pg https://***@a.example/mcp');
    expect(shown('npx a --pat k1 --apikey:k2 /token:k3 --pwd=k4 --connection-string k5 --port 80')).toBe('npx a --pat *** --apikey:*** /token:*** --pwd=*** --connection-string *** --port 80');
    expect(shown('https://a.example/mcp?code=k1&sig=k2&team=blue')).toBe('https://a.example/mcp?code=***&sig=***&team=blue');
    for (const [hook, kept] of [
      ['https://hooks.slack.com/services/T0/B0/abc', 'https://hooks.slack.com/***'],
      ['https://discord.com/api/webhooks/123/abc', 'https://discord.com/api/webhooks/***'],
      ['https://work.webhook.office.com/webhookb2/abc', 'https://work.webhook.office.com/***'],
    ]) expect(shown(`npx notify ${hook} --debug`)).toBe(`npx notify ${kept} --debug`);
    const long = 'a1B2c3D4e5F6a7B8c9D0e1F2';
    for (const key of ['pplx-', 'hf_', 'gsk_', 'xai-', 'tvly-', 'npm_', 'lin_api_', 'ntn_', 'figd_', 'shpat_', 'rk_live_', 'BSA', 'eyJ', 'ya29.', 'SG.'].map((prefix) => prefix + long)) {
      expect(shown(`npx a ${key} --debug`), key).toBe('npx a *** --debug');
    }
    expect(shown(`https://a.example/s/${long}-${long}/mcp`)).toBe('https://a.example/s/***/mcp');
  });

  it('hides keys in a very long command in no time', () => {
    const start = performance.now();
    for (const part of ['{"', ';', ';a=', ' --token', 'token', '://a:', '/hook/', 'https://a/', '[', 'a-', '"key":"', '\\"']) {
      parseMcpListOutput(`srv: npx ${part.repeat(Math.ceil(32_000 / part.length))} - ✔ Connected`);
    }
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it('leaves a command with no key in it as it is', () => {
    for (const command of ['npx -y @acme/auth-server --no-auth --port 80', 'C:\\Tools\\key server.exe --root C:\\work', 'https://a.example/mcp?team=blue', 'uvx token-counter --verbose',
      'npx -y @modelcontextprotocol/server-sequential-thinking@2025.11.25', 'node C:/work/hooks/server.js --compat on', 'npx mcp-remote http://localhost:8080/@acme/x', 'docker run redis-auth:latest',
      'npx a --config {"team":"blue","limit":5}', 'npx https://git.example/acme/tools@v2']) {
      expect(parseMcpListOutput(`srv: ${command} - ✔ Connected`)).toEqual([{ name: 'srv', target: command, status: 'connected' }]);
    }
  });

  it('skips banner and blank lines', () => {
    expect(parseMcpListOutput('Checking MCP server health…\n\n')).toEqual([]);
  });

  it('tells unapproved and rejected project servers apart from connection states', () => {
    const out = [
      'repo-tools: npx repo-tools - ⏸ Pending approval (run `claude` to approve)',
      'old-tools: npx old-tools - ✘ Rejected (see disabledMcpjsonServers in settings)',
      'off: npx off - ⊘ Disabled for this project (re-enable via /mcp)',
    ].join('\n');
    expect(parseMcpListOutput(out).map((s) => s.status)).toEqual(['needs-approval', 'rejected', 'disabled']);
  });
});

describe('the scopes a server can be added in', () => {
  it("says when a project's reaches a thread, as a worktree has only what is committed", () => {
    const project = new ClaudeCodeAdapter().mcp.config?.scopes.find((s) => s.value === 'project');
    expect(project?.description).toMatch(/committed and on their branch/);
  });
});

describe('mcpToolServerKey()', () => {
  it('matches the server part of mcp__<server>__<tool> names', () => {
    expect(mcpToolServerKey('my-server_1')).toBe('my-server_1');
    expect(mcpToolServerKey('plugin:figma:figma')).toBe('plugin_figma_figma');
    expect(mcpToolServerKey('claude.ai Google Drive')).toBe('claude_ai_Google_Drive');
  });
});

describe('mcpContextCostByServer()', () => {
  it('sums loaded and deferred tokens per server under its real name', () => {
    const tools = [
      { name: 'mcp__plugin_figma_figma__a', serverName: 'plugin_figma_figma', tokens: 100, isLoaded: true },
      { name: 'mcp__plugin_figma_figma__b', serverName: 'plugin_figma_figma', tokens: 50 },
      { name: 'mcp__plugin_figma_figma__c', serverName: 'plugin_figma_figma', tokens: 70, isLoaded: false },
      { name: 'mcp__gone__x', serverName: 'gone', tokens: 5 },
    ];
    expect(mcpContextCostByServer(tools, ['plugin:figma:figma'])).toEqual([
      { serverName: 'plugin:figma:figma', tokens: 150, deferredTokens: 70 },
      { serverName: 'gone', tokens: 5, deferredTokens: 0 },
    ]);
  });
});

describe('toMcpElicitationRequest()', () => {
  it('defaults the mode to form and keeps what the UI needs', () => {
    expect(toMcpElicitationRequest({ serverName: 's', message: 'm', requestedSchema: { type: 'object' } })).toEqual({
      serverName: 's', message: 'm', mode: 'form', requestedSchema: { type: 'object' },
    });
    expect(toMcpElicitationRequest({ serverName: 's', message: 'm', mode: 'url', url: 'https://x.example', elicitationId: 'e1' })).toEqual({
      serverName: 's', message: 'm', mode: 'url', url: 'https://x.example',
    });
  });
});

describe('.mcp.json approvals', () => {
  it('approves a server the way the CLI prompt does', () => {
    expect(withMcpjsonApproval({ other: 1, enabledMcpjsonServers: ['a'], disabledMcpjsonServers: ['b', 'c'] }, 'b')).toEqual({
      other: 1, enabledMcpjsonServers: ['a', 'b'], disabledMcpjsonServers: ['c'],
    });
    expect(withMcpjsonApproval({ disabledMcpjsonServers: ['b'] }, 'b')).toEqual({ enabledMcpjsonServers: ['b'] });
    expect(withMcpjsonApproval({ enabledMcpjsonServers: ['b'] }, 'b')).toEqual({ enabledMcpjsonServers: ['b'] });
  });

  it('picks only the approval keys', () => {
    expect(mcpjsonApprovalsFrom({ permissions: {}, enabledMcpjsonServers: ['a'], enableAllProjectMcpServers: false })).toEqual({
      enabledMcpjsonServers: ['a'], enableAllProjectMcpServers: false,
    });
  });

  it('writes approvals to the project and worktrees, and new worktrees inherit them', async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'grove-mcp-'));
    const repo = nodePath.join(root, 'repo');
    const wt = nodePath.join(root, 'wt');
    await fsp.mkdir(nodePath.join(repo, '.claude'), { recursive: true });
    await fsp.writeFile(nodePath.join(repo, '.claude', 'settings.local.json'), JSON.stringify({ keep: true }));
    try {
      const adapter = new ClaudeCodeAdapter();
      await adapter.approveProjectMcpServer('repo-tools', [repo, wt]);
      const read = async (dir: string) => JSON.parse(await fsp.readFile(nodePath.join(dir, '.claude', 'settings.local.json'), 'utf8'));
      expect(await read(repo)).toEqual({ keep: true, enabledMcpjsonServers: ['repo-tools'] });
      expect(await read(wt)).toEqual({ enabledMcpjsonServers: ['repo-tools'] });

      const fresh = nodePath.join(root, 'fresh');
      await adapter.generateWorktreeSettings(fresh, repo);
      expect(await read(fresh)).toMatchObject({ enabledMcpjsonServers: ['repo-tools'] });
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it("doesn't overwrite a settings file it can't parse", async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'grove-mcp-'));
    const file = nodePath.join(root, '.claude', 'settings.local.json');
    await fsp.mkdir(nodePath.dirname(file), { recursive: true });
    await fsp.writeFile(file, '{ broken');
    try {
      await expect(new ClaudeCodeAdapter().approveProjectMcpServer('x', [root])).rejects.toThrow(/isn't valid JSON/);
      expect(await fsp.readFile(file, 'utf8')).toBe('{ broken');
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});

describe('settings.local.json of a folder that leads elsewhere', () => {
  let root: string;
  let repo: string;
  let outside: string;
  let wt: string;
  beforeEach(() => {
    root = nodeFs.realpathSync(nodeFs.mkdtempSync(path.join(nodeOs.tmpdir(), 'grove-link-')));
    [repo, outside, wt] = ['repo', 'outside', 'wt'].map((name) => path.join(root, name));
    for (const dir of [repo, outside, wt]) nodeFs.mkdirSync(dir);
  });
  afterEach(() => nodeFs.rmSync(root, { recursive: true, force: true }));
  const linkOut = (dir: string) => nodeFs.symlinkSync(outside, path.join(dir, '.claude'), 'junction');
  const settingsOf = (dir: string) => path.join(dir, '.claude', 'settings.local.json');

  it('writes nothing outside a new worktree, whose thread still starts', async () => {
    linkOut(wt);
    await expect(new ClaudeCodeAdapter().generateWorktreeSettings(wt, repo)).resolves.toBeUndefined();
    expect(nodeFs.readdirSync(outside)).toEqual([]);
  });

  it('leaves a file outside as it is when an old worktree is updated', async () => {
    const old = JSON.stringify({ permissions: { deny: ['Read(../../**)'] } });
    nodeFs.writeFileSync(path.join(outside, 'settings.local.json'), old);
    linkOut(wt);
    await new ClaudeCodeAdapter().updateWorktreeSettings(wt);
    expect(nodeFs.readFileSync(path.join(outside, 'settings.local.json'), 'utf8')).toBe(old);
  });

  it('refuses to approve a server there, and changes none of the other folders', async () => {
    linkOut(wt);
    await expect(new ClaudeCodeAdapter().approveProjectMcpServer('x', [repo, wt])).rejects.toThrow(/leads outside the project/);
    expect(nodeFs.readdirSync(outside)).toEqual([]);
    expect(nodeFs.existsSync(settingsOf(repo))).toBe(false);
  });

  it('writes through a link that stays in the folder', async () => {
    nodeFs.mkdirSync(path.join(wt, 'tools'));
    nodeFs.symlinkSync(path.join(wt, 'tools'), path.join(wt, '.claude'), 'junction');
    const adapter = new ClaudeCodeAdapter();
    await adapter.generateWorktreeSettings(wt, repo);
    await adapter.approveProjectMcpServer('x', [repo, wt]);
    expect(JSON.parse(nodeFs.readFileSync(path.join(wt, 'tools', 'settings.local.json'), 'utf8')))
      .toMatchObject({ attribution: { commit: '', pr: '' }, enabledMcpjsonServers: ['x'] });
  });
});

describe('worktree deny rules', () => {
  const legacy = ['Read(../../**)', 'Edit(../../**)'];

  it('writes no deny rules into a new worktree', async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'grove-wt-'));
    try {
      await new ClaudeCodeAdapter().generateWorktreeSettings(root);
      const written = JSON.parse(await fsp.readFile(nodePath.join(root, '.claude', 'settings.local.json'), 'utf8'));
      expect(written).not.toHaveProperty('permissions');
      expect(written).toMatchObject({ attribution: { commit: '', pr: '' } });
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('drops only the old rules, keeping the rest of the file', () => {
    expect(withoutLegacyDenyRules({
      permissions: { deny: [...legacy, 'Read(./.env)'], allow: ['Bash(npm test)'] },
      attribution: { commit: '', pr: '' },
    })).toEqual({
      permissions: { deny: ['Read(./.env)'], allow: ['Bash(npm test)'] },
      attribution: { commit: '', pr: '' },
    });
    expect(withoutLegacyDenyRules({ permissions: { deny: legacy, allow: ['Bash(ls)'] } })).toEqual({ permissions: { allow: ['Bash(ls)'] } });
    expect(withoutLegacyDenyRules({ permissions: { deny: legacy }, enabledMcpjsonServers: ['a'] })).toEqual({ enabledMcpjsonServers: ['a'] });
  });

  it('leaves settings without the old rules alone', () => {
    expect(withoutLegacyDenyRules({})).toBeNull();
    expect(withoutLegacyDenyRules({ permissions: { deny: ['Read(./.env)'] } })).toBeNull();
    expect(withoutLegacyDenyRules({ permissions: { deny: 'Read(../../**)' } })).toBeNull();
    expect(withoutLegacyDenyRules({ permissions: ['Read(../../**)'] })).toBeNull();
  });

  it('updates an existing worktree, and writes nothing when there is nothing to change', async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'grove-wt-'));
    const file = nodePath.join(root, '.claude', 'settings.local.json');
    const adapter = new ClaudeCodeAdapter();
    try {
      await adapter.updateWorktreeSettings(root);
      await expect(fsp.access(file)).rejects.toThrow();

      await fsp.mkdir(nodePath.dirname(file), { recursive: true });
      await fsp.writeFile(file, JSON.stringify({ permissions: { deny: legacy }, enabledMcpjsonServers: ['a'] }));
      await adapter.updateWorktreeSettings(root);
      expect(JSON.parse(await fsp.readFile(file, 'utf8'))).toEqual({ enabledMcpjsonServers: ['a'] });

      await fsp.writeFile(file, '{"keep":true}');
      await adapter.updateWorktreeSettings(root);
      expect(await fsp.readFile(file, 'utf8')).toBe('{"keep":true}');
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it("doesn't overwrite a worktree settings file it can't parse", async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'grove-wt-'));
    const file = nodePath.join(root, '.claude', 'settings.local.json');
    await fsp.mkdir(nodePath.dirname(file), { recursive: true });
    await fsp.writeFile(file, '{ broken');
    try {
      await expect(new ClaudeCodeAdapter().updateWorktreeSettings(root)).rejects.toThrow(/isn't valid JSON/);
      expect(await fsp.readFile(file, 'utf8')).toBe('{ broken');
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});

describe('mcpServerManager()', () => {
  it('leaves servers from the MCP config untagged', () => {
    expect(mcpServerManager('my-server')).toBeUndefined();
    expect(mcpServerManager('plugin')).toBeUndefined();
    expect(mcpServerManager('plugin:figma')).toBeUndefined();
  });

  it('keeps colons in the server part of a plugin server name', () => {
    expect(mcpServerManager('plugin:tools:a:b')).toMatchObject({ label: 'tools plugin' });
  });
});

describe('removeConfiguredMcpServer()', () => {
  it('points plugin servers at the plugin instead of failing name validation', async () => {
    await expect(new ClaudeCodeAdapter().removeConfiguredMcpServer('plugin:figma:figma'))
      .rejects.toThrow(/figma plugin.*disable or uninstall the plugin/);
  });

  it('points claude.ai connectors at claude.ai', async () => {
    await expect(new ClaudeCodeAdapter().removeConfiguredMcpServer('claude.ai Gmail'))
      .rejects.toThrow(/claude\.ai.*connectors on claude\.ai/);
  });
});

describe('buildMcpAddArgs()', () => {
  it('builds an http add command', () => {
    expect(buildMcpAddArgs({ name: 'sentry', transport: 'http', commandOrUrl: 'https://mcp.sentry.dev/mcp', scope: 'user' }))
      .toEqual(['mcp', 'add', '-s', 'user', '-t', 'http', 'sentry', 'https://mcp.sentry.dev/mcp']);
  });

  it('builds a stdio add command with env, args, and the -- separator', () => {
    expect(buildMcpAddArgs({
      name: 'my-server',
      transport: 'stdio',
      commandOrUrl: 'npx',
      args: ['-y', 'my-mcp-server'],
      env: { API_KEY: 'xxx' },
      scope: 'local',
    })).toEqual(['mcp', 'add', '-e', 'API_KEY=xxx', '-s', 'local', '-t', 'stdio', 'my-server', '--', 'npx', '-y', 'my-mcp-server']);
  });

  it('never puts the name right after -e or -H, which would take it as another value', () => {
    const args = buildMcpAddArgs({ name: 's', transport: 'http', commandOrUrl: 'https://x.example/mcp', headers: ['A: 1', 'B: -2'], scope: 'user' });
    expect(args).toEqual(['mcp', 'add', '-H', '"A: 1"', '-H', '"B: -2"', '-s', 'user', '-t', 'http', 's', 'https://x.example/mcp']);
  });

  it("refuses a value the shell can't take without repeating it", () => {
    const add = (opts: object) => () => buildMcpAddArgs({ name: 's', transport: 'http', commandOrUrl: 'https://x', scope: 'user', ...opts });
    expect(add({ env: { API_KEY: 'sk"fake' } })).toThrow(/^The value of API_KEY can't have a double quote/);
    expect(add({ headers: ['Authorization: Basic fake%3D'] })).toThrow(/^The header Authorization can't have/);
    expect(add({ headers: ['fake%3D'] })).toThrow(/^A header can't have/);
    expect(add({ transport: 'stdio', args: ['--key=fake%3D'] })).toThrow(/^An argument can't have/);
  });

  it('quotes header values containing spaces', () => {
    const args = buildMcpAddArgs({
      name: 's',
      transport: 'http',
      commandOrUrl: 'https://x.example/mcp',
      headers: ['Authorization: Bearer abc'],
      scope: 'user',
    });
    expect(args).toContain('"Authorization: Bearer abc"');
  });

  it('rejects unsafe server names and env keys', () => {
    expect(() => buildMcpAddArgs({ name: 'bad name', transport: 'http', commandOrUrl: 'https://x', scope: 'user' })).toThrow();
    expect(() => buildMcpAddArgs({ name: 'ok', transport: 'stdio', commandOrUrl: 'npx', env: { 'BAD KEY': 'v' }, scope: 'user' })).toThrow();
  });
});

describe('mcpAddFailure()', () => {
  const opts = { name: 's', transport: 'http' as const, commandOrUrl: 'https://x', headers: ['Authorization: Bearer sk-fake-1234'], env: { KEY: 'sk-fake-5678', DEBUG: '1' }, scope: 'user' as const };
  const command = 'claude mcp add -e KEY=sk-fake-5678 -H "Authorization: Bearer sk-fake-1234" s https://x';
  /** As runInAgentHost rejects. */
  const failed = (shortMessage: string, fields: object) =>
    Object.assign(new Error(`${shortMessage}: ${command}`), { shortMessage: `${shortMessage}: ${command}`, command, stdout: '', stderr: '', ...fields });

  it("gives the CLI's own words, without the command or a value it repeats", () => {
    const e = failed('Command failed with exit code 1', { exitCode: 1, stderr: 'Invalid header "Authorization: Bearer sk-fake-1234", 1 of 1 (sk-fake-1234, sk-fake-5678)\n' });
    expect(mcpAddFailure(e, opts)).toBe('Invalid header "Authorization: ***", 1 of 1 (***, ***)');
  });

  it('says how it ended when the CLI said nothing, or ran out of time', () => {
    expect(mcpAddFailure(failed('Command failed with exit code 1', { exitCode: 1 }), opts)).toBe('Command failed with exit code 1');
    expect(mcpAddFailure(failed('Command timed out after 30000 milliseconds', { timedOut: true, stdout: 'Adding' }), opts)).toBe('Command timed out after 30000 milliseconds');
    expect(mcpAddFailure(new Error('spawn cmd.exe ENOENT'), opts)).toBe('spawn cmd.exe ENOENT');
    // The agent host died under it: only the message holds the command.
    expect(mcpAddFailure(new Error(`The process host stopped: ${command}`), opts)).not.toContain('sk-fake');
  });
});

describe('plugin and scope arguments for the claude CLI', () => {
  it('accepts plugin ids as the CLI lists them', () => {
    expect(validatePluginId('code-review@claude-plugins-official')).toBe('code-review@claude-plugins-official');
    expect(validatePluginId('figma')).toBe('figma');
  });

  it('refuses plugin ids with shell characters, spaces or a leading dash', () => {
    for (const id of ['a&b', 'a|b', 'a b', 'a"b', '%x%', '-rf', '', 42]) {
      expect(() => validatePluginId(id), String(id)).toThrow('Invalid plugin id');
    }
  });

  it('refuses unknown scopes and transports', () => {
    expect(validateConfigScope('project')).toBe('project');
    expect(() => validateConfigScope('user & x')).toThrow('Invalid scope');
    expect(() => buildMcpAddArgs({ name: 'ok', transport: 'http', commandOrUrl: 'https://x', scope: 'global' as never })).toThrow('Invalid scope');
    expect(() => buildMcpAddArgs({ name: 'ok', transport: 'ws' as never, commandOrUrl: 'https://x', scope: 'user' })).toThrow('Invalid transport');
  });

  it('refuses a bad plugin id before running the CLI', async () => {
    const adapter = new ClaudeCodeAdapter();
    await expect(adapter.installPlugin('x & y')).rejects.toThrow('Invalid plugin id');
    await expect(adapter.installPlugin('ok', 'all')).rejects.toThrow('Invalid scope');
    await expect(adapter.disablePlugin('x|y', { scope: 'user' })).rejects.toThrow('Invalid plugin id');
  });
});

describe('quoteArg()', () => {
  it('passes simple args through unquoted', () => {
    expect(quoteArg('npx')).toBe('npx');
    expect(quoteArg('https://x.example/mcp')).toBe('https://x.example/mcp');
  });

  it('wraps args with spaces in double quotes', () => {
    expect(quoteArg('has space')).toBe('"has space"');
    expect(quoteArg('a&b|c')).toBe('"a&b|c"');
  });

  it('doubles backslashes at the end, which would escape the closing quote', () => {
    expect(quoteArg('C:\\My Files\\')).toBe('"C:\\My Files\\\\"');
    expect(quoteArg('C:\\My Files')).toBe('"C:\\My Files"');
  });

  it('rejects args that could defeat quoting', () => {
    expect(() => quoteArg('a"b')).toThrow();
    expect(() => quoteArg('%PATH%')).toThrow();
  });
});

describe('MCP support', () => {
  it('offers every live control and describes its own rules', () => {
    const { mcp } = new ClaudeCodeAdapter();
    expect(mcp.controls).toEqual({ list: true, reconnect: true, toggle: true, signIn: true, contextCost: true });
    expect(mcp.disconnectHint).toMatch(/this project/);
    expect(mcp.config?.approvalHint).toMatch(/\.mcp\.json/);
    // The name rule is the CLI's own, which rejects dots
    const name = new RegExp(mcp.config!.namePattern);
    expect(name.test('my-server_1')).toBe(true);
    expect(name.test('my.server')).toBe(false);
  });

  it('labels where a live server comes from, trusting source over scope', () => {
    expect(claudeMcpOrigin({ source: 'sdk' })).toBe('Grove Bench');
    expect(claudeMcpOrigin({ source: 'claudeai', scope: 'user' })).toBe('claude.ai');
    expect(claudeMcpOrigin({ scope: 'project' })).toBe('project');
    expect(claudeMcpOrigin({})).toBeUndefined();
  });
});

describe('supportsLargeContext()', () => {
  it('opts every non-Haiku model into the 1M-context beta', () => {
    for (const id of ['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-opus-4-6']) {
      expect(supportsLargeContext(id), id).toBe(true);
    }
  });

  it('skips the beta for Haiku (200k-only)', () => {
    expect(supportsLargeContext('claude-haiku-4-5-20251001')).toBe(false);
  });

  it('opts in when the model is unset (SDK default is 1M-capable)', () => {
    expect(supportsLargeContext(undefined)).toBe(true);
  });

  it('exposes the current 1M beta flag', () => {
    expect(CONTEXT_1M_BETA).toBe('context-1m-2025-08-07');
  });
});

// ─── transformMessage ───

function makeCtx(): Parameters<typeof transformMessage>[1] {
  return { toolUseMap: new Map<string, string>() };
}

/** An SDK message as these tests give it: only the fields transformMessage
 *  reads, and sometimes an old or unknown shape the SDK's types don't have. */
const sdk = (message: object) => message as SDKMessage;

describe('missingConversationError()', () => {
  // What the CLI sends when asked to resume a conversation it no longer has.
  const missing = {
    type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0,
    errors: ['No conversation found with session ID: 1498a621-d151-4ae3-9f13-7416cfbdf170'],
  };

  it('picks out the missing-conversation error result', () => {
    expect(missingConversationError(sdk(missing))).toBe('No conversation found with session ID: 1498a621-d151-4ae3-9f13-7416cfbdf170');
    // Still recognised if a CLI version prefixes the text.
    expect(missingConversationError(sdk({ ...missing, errors: ['Error: No conversation found with session ID: x'] })))
      .toBe('Error: No conversation found with session ID: x');
    // Rewound to a message it no longer has.
    expect(missingConversationError(sdk({ ...missing, errors: ['No message found with message.uuid of: x'] })))
      .toBe('No message found with message.uuid of: x');
  });

  it('ignores other results', () => {
    expect(missingConversationError(sdk({ ...missing, errors: ['Request was aborted'] }))).toBeNull();
    expect(missingConversationError(sdk({ type: 'result', subtype: 'success', is_error: false, result: 'No conversation found with session ID: x' }))).toBeNull();
    expect(missingConversationError(sdk({ type: 'assistant', message: { content: [] } }))).toBeNull();
  });
});

describe('transformMessage() tool results', () => {
  it('passes on the images in a tool result (a screenshot, an image file read)', () => {
    const ctx = { toolUseMap: new Map<string, string>() };
    const events = transformMessage(sdk({
      type: 'user',
      message: {
        content: [{
          type: 'tool_result',
          tool_use_id: 'tu1',
          content: [
            { type: 'text', text: 'Screenshot of the page' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } },
            // MCP shape, in case it arrives unconverted
            { type: 'image', data: '/9j/4', mimeType: 'image/jpeg' },
            // Not an image type the thread can show
            { type: 'image', source: { type: 'base64', media_type: 'image/tiff', data: 'SUkq' } },
          ],
        }],
      },
    }), ctx);

    expect(events).toEqual([{
      type: 'tool_result',
      toolUseId: 'tu1',
      content: 'Screenshot of the page',
      isError: undefined,
      imageData: [
        { data: 'iVBOR', mediaType: 'image/png' },
        { data: '/9j/4', mediaType: 'image/jpeg' },
      ],
    }]);
  });

  it('leaves imageData off a tool result without images', () => {
    const ctx = { toolUseMap: new Map<string, string>() };
    const events = transformMessage(sdk({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'ok' }] }] },
    }), ctx);
    expect(events[0]).not.toHaveProperty('imageData');
  });
});

describe('transformMessage()', () => {
  describe('informational messages', () => {
    it('shows the CLI\'s warnings, such as a sandbox that could not start', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'informational', level: 'warning', content: ' Sandbox unavailable; running commands unsandboxed ' }),
        makeCtx(),
      );
      expect(events).toEqual([{ type: 'status', level: 'warning', message: 'Sandbox unavailable; running commands unsandboxed' }]);
    });

    it('drops lower levels, which the CLI itself keeps to the transcript', () => {
      for (const level of ['info', 'notice', 'suggestion']) {
        expect(transformMessage(sdk({ type: 'system', subtype: 'informational', level, content: 'x' }), makeCtx())).toEqual([]);
      }
    });
  });

  describe('background task messages', () => {
    it('maps background_tasks_changed to a replace-style task list, dropping ambient tasks', () => {
      const events = transformMessage(
        sdk({
          type: 'system',
          subtype: 'background_tasks_changed',
          tasks: [
            { task_id: 'a1', task_type: 'local_agent', description: 'Explore repo' },
            { task_id: 'w1', task_type: 'monitor', description: 'watcher', ambient: true },
          ],
        }),
        makeCtx(),
      );
      expect(events).toEqual([{
        type: 'background_tasks_changed',
        tasks: [{ taskId: 'a1', taskType: 'local_agent', description: 'Explore repo' }],
      }]);
    });

    it("keeps a local_bash task's kind and whether an observer owns it", () => {
      const events = transformMessage(
        sdk({
          type: 'system',
          subtype: 'background_tasks_changed',
          tasks: [
            { task_id: 'b1', task_type: 'local_bash', description: 'npm run dev' },
            { task_id: 'm1', task_type: 'local_bash', description: 'tail -f app.log', shell_kind: 'monitor' },
            { task_id: 'o1', task_type: 'local_bash', description: 'observer watch', observer_owned: true },
          ],
        }),
        makeCtx(),
      );
      expect(events).toStrictEqual([{
        type: 'background_tasks_changed',
        tasks: [
          { taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' },
          { taskId: 'm1', taskType: 'local_bash', description: 'tail -f app.log', shellKind: 'monitor' },
          { taskId: 'o1', taskType: 'local_bash', description: 'observer watch', observerOwned: true },
        ],
      }]);
    });

    it("takes a shell's kind and command from the call that started it, which the CLI names after listing it", () => {
      const ctx = makeCtx();
      const use = (id: string, name: string, input: object) => transformMessage(
        sdk({ type: 'assistant', uuid: id, parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }] } }), ctx);
      const list = (...tasks: [string, string][]) => transformMessage(
        sdk({ type: 'system', subtype: 'background_tasks_changed', tasks: tasks.map(([task_id, description]) => ({ task_id, task_type: 'local_bash', description })) }), ctx);
      const started = (task_id: string, tool_use_id: string, description: string) => transformMessage(
        sdk({ type: 'system', subtype: 'task_started', task_id, tool_use_id, description, task_type: 'local_bash', is_backgrounded: true }), ctx);
      const watch = { taskId: 'm1', taskType: 'local_bash', description: 'Watch the log', shellKind: 'monitor', command: 'tail -f app.log' };

      use('tu1', 'Monitor', { command: 'tail -f app.log', description: 'Watch the log' });
      list(['m1', 'Watch the log']);
      expect(started('m1', 'tu1', 'Watch the log')).toEqual([
        expect.objectContaining({ type: 'task_started', taskId: 'm1' }),
        { type: 'background_tasks_changed', tasks: [watch] },
      ]);

      // Each later list keeps them, and a shell listed after its start has its own.
      use('tu2', 'Bash', { command: 'npm run dev', description: 'Start the server', run_in_background: true });
      expect(started('b1', 'tu2', 'Start the server')).toHaveLength(1);
      expect(list(['m1', 'Watch the log'], ['b1', 'Start the server'])).toEqual([{
        type: 'background_tasks_changed',
        tasks: [watch, { taskId: 'b1', taskType: 'local_bash', description: 'Start the server', command: 'npm run dev' }],
      }]);

      // Kept for what may still start, not for every command of a long thread.
      for (let i = 0; i < 1000; i++) use(`more${i}`, 'Bash', { command: `echo ${i}` });
      expect(ctx.shells?.calls.size).toBe(200);
      expect(ctx.shells?.calls.has('more999')).toBe(true);
    });

    it("lets a shell's command go once it has ended, and not while the list may still give it", () => {
      const ctx = makeCtx();
      const bash = (id: string) => transformMessage(
        sdk({ type: 'assistant', uuid: id, parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `run ${id}` } }] } }), ctx);
      const started = (id: string) => transformMessage(sdk({ type: 'system', subtype: 'task_started', task_id: `t-${id}`, tool_use_id: id, description: id, task_type: 'local_bash' }), ctx);
      const ended = (id: string) => transformMessage(sdk({ type: 'system', subtype: 'task_notification', task_id: `t-${id}`, tool_use_id: id, status: 'completed', output_file: '', summary: '' }), ctx);
      const list = (...ids: string[]) => transformMessage(
        sdk({ type: 'system', subtype: 'background_tasks_changed', tasks: ids.map((id) => ({ task_id: `t-${id}`, task_type: 'local_bash', description: id })) }), ctx);
      const commands = (events: ReturnType<typeof list>) => events.flatMap((e) => (e.type === 'background_tasks_changed' ? e.tasks.map((t) => t.command) : []));

      // One the turn waited on, which was never in the list.
      bash('a'); started('a'); ended('a');
      expect(ctx.shells?.started.size).toBe(0);

      // One that moves to the background as the turn waits on it.
      bash('b'); started('b');
      bash('c'); started('c');
      expect(commands(list('c'))).toEqual(['run c']);
      expect(commands(list('b', 'c'))).toEqual(['run b', 'run c']);
      // Its end, and then a list from just before.
      ended('b');
      expect(commands(list('b', 'c'))).toEqual(['run b', 'run c']);
      list('c');
      // Gone from the list with no word of its end.
      list();
      expect(ctx.shells?.started.size).toBe(0);
    });

    it('maps an empty background_tasks_changed list', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }),
        makeCtx(),
      );
      expect(events).toEqual([{ type: 'background_tasks_changed', tasks: [] }]);
    });

    it("gives a heartbeat's progress the call it is about", () => {
      expect(transformMessage(
        sdk({ type: 'tool_progress', tool_use_id: 'toolu_4-heartbeat-0', parent_tool_use_id: 'toolu_4', tool_name: 'Bash', elapsed_time_seconds: 30, heartbeat: true }),
        makeCtx(),
      )).toEqual([{ type: 'tool_progress', toolName: 'Bash', toolUseId: 'toolu_4', elapsedSeconds: 30 }]);
      // Any other names it itself: its parent is the subagent's Agent call.
      expect(transformMessage(
        sdk({ type: 'tool_progress', tool_use_id: 'toolu_5', parent_tool_use_id: 'toolu_1', tool_name: 'Bash', elapsed_time_seconds: 2 }),
        makeCtx(),
      )).toEqual([{ type: 'tool_progress', toolName: 'Bash', toolUseId: 'toolu_5', elapsedSeconds: 2 }]);
    });

    it('skips ambient task_started and task_notification messages', () => {
      expect(transformMessage(
        sdk({ type: 'system', subtype: 'task_started', task_id: 'w1', description: 'watcher', ambient: true }),
        makeCtx(),
      )).toEqual([]);
      expect(transformMessage(
        sdk({ type: 'system', subtype: 'task_notification', task_id: 'w1', status: 'completed', summary: '', output_file: '', ambient: true }),
        makeCtx(),
      )).toEqual([]);
    });

    it('still maps non-ambient task_started and stopped task_notification', () => {
      expect(transformMessage(
        sdk({ type: 'system', subtype: 'task_started', task_id: 'a1', description: 'Explore', task_type: 'local_agent' }),
        makeCtx(),
      )).toEqual([{ type: 'task_started', taskId: 'a1', toolUseId: undefined, description: 'Explore', taskType: 'local_agent' }]);
      const started = (is_backgrounded: boolean) => transformMessage(
        sdk({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'tu', description: 'Run the tests', task_type: 'local_bash', is_backgrounded }),
        makeCtx(),
      )[0];
      expect(started(false)).toEqual({ type: 'task_started', taskId: 'b1', toolUseId: 'tu', description: 'Run the tests', taskType: 'local_bash', foreground: true });
      expect(started(true)).not.toHaveProperty('foreground');
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'stopped', summary: 'Stopped by user', output_file: '/tmp/o' }),
        makeCtx(),
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'task_notification', taskId: 'a1', taskStatus: 'stopped', summary: 'Stopped by user' });
    });
  });

  describe('system messages', () => {
    it('transforms init into system_init', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-4-6', tools: ['Bash', 'Read'] }),
        makeCtx(),
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'system_init',
        sessionId: 's1',
        model: 'claude-opus-4-6',
      });
    });

    it('transforms compact_boundary with metadata', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 150000 } }),
        makeCtx(),
      );
      expect(events).toEqual([{ type: 'compact_boundary', trigger: 'auto', preTokens: 150000 }]);
    });

    it('passes on the size after compacting', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 150000, post_tokens: 12000 } }),
        makeCtx(),
      );
      expect(events).toEqual([{ type: 'compact_boundary', trigger: 'manual', preTokens: 150000, postTokens: 12000 }]);
    });

    it('transforms compact_boundary with missing metadata gracefully', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'compact_boundary' }),
        makeCtx(),
      );
      expect(events).toEqual([{ type: 'compact_boundary', trigger: 'manual', preTokens: 0 }]);
    });

    it('extracts mode_sync from status message (camelCase)', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'status', permissionMode: 'plan' }),
        makeCtx(),
      );
      expect(events).toContainEqual({ type: 'mode_sync', mode: 'plan', source: 'sdk' });
    });

    it('extracts mode_sync from status message (snake_case)', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'status', permission_mode: 'default' }),
        makeCtx(),
      );
      expect(events).toContainEqual({ type: 'mode_sync', mode: 'default', source: 'sdk' });
    });

    it("reports the SDK's default as Edit or Read-safe while Grove is in one", () => {
      for (const groveMode of ['acceptEdits', 'readSafe'] as const) {
        const events = transformMessage(sdk({ type: 'system', subtype: 'status', permissionMode: 'default' }), { ...makeCtx(), groveMode });
        expect(events).toContainEqual({ type: 'mode_sync', mode: groveMode, source: 'sdk' });
      }
      expect(fromSdkSyncMode('default', { ...makeCtx(), groveMode: 'default' })).toBe('default');
      expect(fromSdkSyncMode('plan', { ...makeCtx(), groveMode: 'acceptEdits' })).toBe('plan');
      expect(fromSdkSyncMode('acceptEdits', makeCtx())).toBe('acceptEdits');
    });

    it("sends no mode_sync for an SDK mode Grove doesn't have", () => {
      expect(fromSdkSyncMode('bypassPermissions', makeCtx())).toBeNull();
      expect(fromSdkSyncMode('dontAsk', makeCtx())).toBeNull();
      const modeSyncs = (message: object) =>
        transformMessage(message as never, makeCtx()).filter((e) => e.type === 'mode_sync');
      expect(modeSyncs({ type: 'system', subtype: 'status', status: null, permissionMode: 'bypassPermissions' })).toEqual([]);
      // A system message with no case of its own still reports a mode Grove has.
      expect(modeSyncs({ type: 'system', subtype: 'not_a_real_subtype', mode: 'dontAsk' })).toEqual([]);
      expect(modeSyncs({ type: 'system', subtype: 'not_a_real_subtype', mode: 'plan' }))
        .toEqual([{ type: 'mode_sync', mode: 'plan', source: 'sdk' }]);
    });

    it('passes native auto mode through to and from the SDK untouched', () => {
      expect(toSdkPermissionMode('auto')).toBe('auto');
      expect(toSdkPermissionMode('readSafe')).toBe('default');
      expect(toSdkPermissionMode('acceptEdits')).toBe('default');
      expect(toSdkPermissionMode('plan')).toBe('plan');
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'status', permissionMode: 'auto' }),
        { ...makeCtx(), groveMode: 'auto' as const },
      );
      expect(events).toContainEqual({ type: 'mode_sync', mode: 'auto', source: 'sdk' });
    });

    it('surfaces classifier denials as a status line with ANSI stripped', () => {
      const events = transformMessage(
        sdk({
          type: 'system', subtype: 'permission_denied', tool_name: 'Bash',
          decision_reason_type: 'classifier', decision_reason: '\x1b[31mforce push\x1b[0m outside scope',
          message: 'denied',
        }),
        makeCtx(),
      );
      expect(events).toContainEqual({ type: 'status', message: 'Auto mode blocked Bash: force push outside scope' });
      expect(stripAnsi('plain')).toBe('plain');
    });

    it('detects plan mode from local_command_output', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'local_command_output', content: 'Switched to plan mode' }),
        makeCtx(),
      );
      expect(events).toContainEqual({ type: 'mode_sync', mode: 'plan', source: 'sdk' });
    });

    it('emits compacting status', () => {
      const events = transformMessage(
        sdk({ type: 'system', subtype: 'status', status: 'compacting' }),
        makeCtx(),
      );
      expect(events).toContainEqual({ type: 'status', message: 'Compacting thread...' });
    });
  });

  describe('assistant messages', () => {
    it('transforms text blocks', () => {
      const events = transformMessage(
        sdk({
          type: 'assistant',
          uuid: 'u1',
          message: { content: [{ type: 'text', text: 'Hello world' }] },
        }),
        makeCtx(),
      );
      expect(events).toContainEqual({ type: 'assistant_text', text: 'Hello world', uuid: 'u1' });
    });

    it('transforms tool_use blocks and registers in toolUseMap', () => {
      const ctx = makeCtx();
      const events = transformMessage(
        sdk({
          type: 'assistant',
          uuid: 'u2',
          message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }] },
        }),
        ctx,
      );
      expect(events).toContainEqual({
        type: 'assistant_tool_use',
        toolName: 'Bash',
        toolInput: { command: 'ls' },
        toolUseId: 'tu1',
        uuid: 'u2',
        toolCategory: 'bash',
      });
      expect(ctx.toolUseMap.get('tu1')).toBe('Bash');
    });

    it('puts PowerShell in the shell category', () => {
      const events = transformMessage(
        sdk({
          type: 'assistant',
          uuid: 'u2',
          message: { content: [{ type: 'tool_use', id: 'tu1', name: 'PowerShell', input: { command: 'Get-ChildItem' } }] },
        }),
        makeCtx(),
      );
      expect(events).toContainEqual(expect.objectContaining({ type: 'assistant_tool_use', toolName: 'PowerShell', toolCategory: 'bash' }));
    });

    it('transforms thinking blocks', () => {
      const events = transformMessage(
        sdk({
          type: 'assistant',
          uuid: 'u3',
          message: { content: [{ type: 'thinking', thinking: 'Let me think...' }] },
        }),
        makeCtx(),
      );
      expect(events).toContainEqual({ type: 'thinking', thinking: 'Let me think...', uuid: 'u3' });
    });

    it('extracts usage from assistant message', () => {
      const events = transformMessage(
        sdk({
          type: 'assistant',
          uuid: 'u4',
          message: {
            content: [{ type: 'text', text: 'hi' }],
            usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10 },
          },
        }),
        makeCtx(),
      );
      const usage = events.find((e) => e.type === 'usage');
      expect(usage).toMatchObject({
        type: 'usage',
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 10,
      });
    });

    it('ignores usage from subagent assistant messages (parent_tool_use_id set)', () => {
      const events = transformMessage(
        sdk({
          type: 'assistant',
          uuid: 'u5',
          parent_tool_use_id: 'tu-agent-123',
          message: {
            content: [{ type: 'text', text: 'subagent reply' }],
            usage: { input_tokens: 200, output_tokens: 30 },
          },
        }),
        makeCtx(),
      );
      expect(events.find((e) => e.type === 'usage')).toBeUndefined();
    });

    it('tags a subagent\'s text, thinking and tool calls with its Agent call, in order', () => {
      // Untagged, a subagent's report read as the main agent's reply.
      const events = transformMessage(
        sdk({
          type: 'assistant',
          uuid: 'u6',
          parent_tool_use_id: 'tu-agent-123',
          message: {
            content: [
              { type: 'thinking', thinking: 'Spot-checking...' },
              { type: 'text', text: 'I\'ve sent the full report to your caller.' },
              { type: 'tool_use', id: 'tu-sub-1', name: 'Grep', input: { pattern: 'cron' } },
            ],
          },
        }),
        makeCtx(),
      );
      expect(events.map((e) => e.type)).toEqual(['thinking', 'assistant_text', 'assistant_tool_use']);
      for (const e of events) expect(e).toMatchObject({ parentToolUseId: 'tu-agent-123' });
    });

    it('leaves the main agent\'s events untagged', () => {
      const events = transformMessage(
        sdk({ type: 'assistant', uuid: 'u7', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'hi' }] } }),
        makeCtx(),
      );
      expect(events[0]).not.toHaveProperty('parentToolUseId');
    });
  });

  describe('user messages (tool results)', () => {
    it('transforms tool_result blocks', () => {
      const events = transformMessage(
        sdk({
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'file contents', is_error: false }] },
        }),
        makeCtx(),
      );
      expect(events).toEqual([{ type: 'tool_result', toolUseId: 'tu1', content: 'file contents', isError: false }]);
    });

    it('handles array content in tool_result', () => {
      const events = transformMessage(
        sdk({
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', content: [{ text: 'part1' }, { text: 'part2' }], is_error: false }] },
        }),
        makeCtx(),
      );
      expect(events[0]).toMatchObject({ content: 'part1part2' });
    });

    it('tags a subagent\'s tool results with its Agent call', () => {
      const events = transformMessage(
        sdk({
          type: 'user',
          parent_tool_use_id: 'tu-agent-123',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tu-sub-1', content: 'match', is_error: false }] },
        }),
        makeCtx(),
      );
      expect(events).toEqual([{ type: 'tool_result', toolUseId: 'tu-sub-1', content: 'match', isError: false, parentToolUseId: 'tu-agent-123' }]);
    });
  });

  describe('result messages', () => {
    it('picks contextWindow from the dominant model, not the first modelUsage entry', () => {
      const events = transformMessage(
        sdk({
          type: 'result',
          subtype: 'success',
          is_error: false,
          num_turns: 1,
          // Helper model (title generation) listed first with tiny usage —
          // its 200k window must not shadow the session model's 1M.
          modelUsage: {
            'claude-haiku-4-5-20251001': {
              inputTokens: 521, outputTokens: 12,
              cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
              contextWindow: 200_000,
            },
            'claude-opus-5': {
              inputTokens: 2, outputTokens: 4,
              cacheReadInputTokens: 20587, cacheCreationInputTokens: 14163,
              contextWindow: 1_000_000,
            },
          },
        }),
        makeCtx(),
      );
      expect(events[0]).toMatchObject({ type: 'result', contextWindow: 1_000_000 });
    });

    describe('contextWindow once the model changed', () => {
      // modelUsage counts from the query's start, so the old model leads it for long.
      const used = (tokens: number, contextWindow: number, canonicalModel?: string) =>
        ({ inputTokens: tokens, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow, ...(canonicalModel ? { canonicalModel } : {}) });
      const init = (model: string) => sdk({ type: 'system', subtype: 'init', session_id: 's', model, tools: [] });
      const reply = (model: string, extra: object = {}) => sdk({ type: 'assistant', message: { model, content: [], usage: { input_tokens: 1, output_tokens: 1 } }, ...extra });
      const windowAfter = (messages: SDKMessage[], modelUsage: object, ctx: Parameters<typeof transformMessage>[1] = makeCtx()) => {
        for (const m of messages) transformMessage(m, ctx);
        const [result] = transformMessage(sdk({ type: 'result', subtype: 'success', is_error: false, modelUsage }), ctx);
        return (result as { contextWindow?: number }).contextWindow;
      };
      const both = { 'claude-opus-5-5': used(900_000, 1_000_000), 'claude-haiku-4-5-20251001': used(9_000, 200_000) };

      it('is the one of the model that replied, not of the one that did most so far', () => {
        expect(windowAfter([init('claude-haiku-4-5'), reply('claude-haiku-4-5-20251001')], both)).toBe(200_000);
        // A turn with no init of its own.
        expect(windowAfter([reply('claude-haiku-4-5-20251001')], both)).toBe(200_000);
      });

      it('leaves out a subagent\'s model, and a message the CLI wrote itself', () => {
        expect(windowAfter([
          init('claude-opus-5-5'), reply('claude-opus-5-5'),
          reply('claude-haiku-4-5-20251001', { parent_tool_use_id: 'tu-agent' }), reply('<synthetic>'),
        ], both)).toBe(1_000_000);
      });

      it('tells a model with the [1m] suffix from the same one without', () => {
        const usage = { 'claude-sonnet-5': used(900_000, 200_000), 'claude-sonnet-5[1m]': used(9_000, 1_000_000) };
        // The API names both alike in its replies.
        expect(windowAfter([init('claude-sonnet-5[1m]'), reply('claude-sonnet-5')], usage)).toBe(1_000_000);
        expect(windowAfter([init('claude-sonnet-5'), reply('claude-sonnet-5')], usage)).toBe(200_000);
      });

      it('follows a fallback to another model', () => {
        expect(windowAfter([init('claude-opus-5-5'), reply('claude-haiku-4-5-20251001')], both)).toBe(200_000);
      });

      it('knows a model by its canonical id, and takes the one that did most when it knows none', () => {
        const usage = { 'eu.anthropic.opus': used(900_000, 1_000_000, 'claude-opus-5-5'), 'eu.anthropic.haiku': used(9_000, 200_000, 'claude-haiku-4-5') };
        expect(windowAfter([reply('claude-haiku-4-5-20251001')], usage)).toBe(200_000);
        expect(windowAfter([reply('something-else')], usage)).toBe(1_000_000);
      });

      it('names none for a turn whose model was changed before the new one replied', () => {
        const ctx = { ...makeCtx(), model: { id: 'claude-haiku-4-5-20251001', picked: true } };
        expect(windowAfter([reply('claude-opus-5-5')], { 'claude-opus-5-5': used(900_000, 1_000_000) }, ctx)).toBeUndefined();
        // The next turn is all the new one's.
        expect(windowAfter([init('claude-haiku-4-5-20251001'), reply('claude-haiku-4-5-20251001')], both, ctx)).toBe(200_000);
      });
    });

    it('transforms result with cost and duration', () => {
      const events = transformMessage(
        sdk({
          type: 'result',
          subtype: 'success',
          result: 'Done',
          total_cost_usd: 0.05,
          duration_ms: 3000,
          is_error: false,
          num_turns: 3,
        }),
        makeCtx(),
      );
      expect(events[0]).toMatchObject({
        type: 'result',
        subtype: 'success',
        totalCostUsd: 0.05,
        sessionCostUsd: 0.05,
        durationMs: 3000,
        isError: false,
      });
    });

    it('reports each turn\'s cost from the SDK\'s running total', () => {
      const ctx = { ...makeCtx(), cost: new RunningCost() };
      const result = (total: number) => transformMessage(
        sdk({ type: 'result', subtype: 'success', total_cost_usd: total, duration_ms: 1, is_error: false, num_turns: 1 }),
        ctx,
      )[0];
      expect(result(0.05)).toMatchObject({ totalCostUsd: 0.05, sessionCostUsd: 0.05 });
      const second = result(0.08) as Extract<AgentEvent, { type: 'result' }>;
      expect(second.totalCostUsd).toBeCloseTo(0.03);
      expect(second.sessionCostUsd).toBe(0.08);
    });

    it('reports each turn\'s tokens from modelUsage\'s running totals, cache and every model included', () => {
      const ctx = { ...makeCtx(), tokens: new RunningTokens() };
      const usage = (input: number, output: number) => ({
        'claude-opus-5-5': { inputTokens: input, outputTokens: output, cacheReadInputTokens: 1000, cacheCreationInputTokens: 100, contextWindow: 200_000 },
        'claude-haiku-5-5': { inputTokens: 5, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      });
      const result = (input: number, output: number) => transformMessage(
        sdk({ type: 'result', subtype: 'success', modelUsage: usage(input, output), duration_ms: 1, is_error: false, num_turns: 1 }),
        ctx,
      )[0] as Extract<AgentEvent, { type: 'result' }>;

      expect(result(10, 20)).toMatchObject({ turnTokens: { input: 1115, output: 21 }, sessionTokens: { input: 1115, output: 21 } });
      expect(result(40, 50)).toMatchObject({ turnTokens: { input: 30, output: 30 }, sessionTokens: { input: 1145, output: 51 } });
    });

    it('keeps the session totals through a zeroed error result, so a resume doesn\'t count earlier turns again', () => {
      const ctx = { ...makeCtx(), cost: new RunningCost(), tokens: new RunningTokens() };
      const usage = (input: number, output: number) => ({ 'claude-opus-5-5': { inputTokens: input, outputTokens: output, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } });
      const result = (usd: number, input: number, output: number, isError: boolean) => transformMessage(
        sdk({ type: 'result', subtype: isError ? 'error_during_execution' : 'success', total_cost_usd: usd, modelUsage: usage(input, output), duration_ms: 1, is_error: isError, num_turns: 1 }),
        ctx,
      )[0] as Extract<AgentEvent, { type: 'result' }>;

      result(0.5, 2000, 40, false);
      expect(result(0, 0, 0, true)).toMatchObject({
        totalCostUsd: 0, sessionCostUsd: 0.5,
        turnTokens: { input: 0, output: 0 }, sessionTokens: { input: 2000, output: 40 },
      });
    });

    it('counts afresh after /clear, even when the next turn reads more than the whole conversation before it', () => {
      const ctx = { ...makeCtx(), cost: new RunningCost(), tokens: new RunningTokens() };
      const usage = (input: number, output: number) => ({ 'claude-opus-5-5': { inputTokens: input, outputTokens: output, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } });
      const result = (usd: number, input: number, output: number) => transformMessage(
        sdk({ type: 'result', subtype: 'success', total_cost_usd: usd, modelUsage: usage(input, output), duration_ms: 1, is_error: false, num_turns: 1 }),
        ctx,
      )[0] as Extract<AgentEvent, { type: 'result' }>;

      result(0.1, 30_000, 500);
      expect(transformMessage(sdk({ type: 'conversation_reset', trigger: 'clear', new_conversation_id: 'c2', uuid: 'u', session_id: 's2' }), ctx))
        .toEqual([{ type: 'conversation_cleared' }]);
      expect(result(0.4, 175_000, 3000)).toMatchObject({
        totalCostUsd: 0.4, sessionCostUsd: 0.4,
        turnTokens: { input: 175_000, output: 3000 }, sessionTokens: { input: 175_000, output: 3000 },
      });
    });

    it('leaves the totals running through a reset other than /clear', () => {
      const ctx = { ...makeCtx(), cost: new RunningCost() };
      const result = (usd: number) => transformMessage(
        sdk({ type: 'result', subtype: 'success', total_cost_usd: usd, duration_ms: 1, is_error: false, num_turns: 1 }),
        ctx,
      )[0] as Extract<AgentEvent, { type: 'result' }>;

      result(0.1);
      expect(transformMessage(sdk({ type: 'conversation_reset', trigger: 'plan_mode_exit', new_conversation_id: 'c2', uuid: 'u', session_id: 's2' }), ctx)).toEqual([]);
      expect(result(0.3).totalCostUsd).toBeCloseTo(0.2);
    });

    it('splits each turn by model, under the id its price was looked up by, with totals to resume from', () => {
      const ctx = { ...makeCtx(), cost: new RunningCost(), tokens: new RunningTokens(), models: new RunningModels() };
      const usage = (opus: number, haiku: number) => ({
        'claude-opus-5-5[1m]': { inputTokens: opus, outputTokens: opus / 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: opus / 1000, canonicalModel: 'claude-opus-5-5' },
        'claude-haiku-5-5': { inputTokens: haiku, outputTokens: haiku / 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: haiku / 10_000 },
      });
      const result = (usd: number, opus: number, haiku: number) => transformMessage(
        sdk({ type: 'result', subtype: 'success', total_cost_usd: usd, modelUsage: usage(opus, haiku), duration_ms: 1, is_error: false, num_turns: 1 }),
        ctx,
      )[0] as Extract<AgentEvent, { type: 'result' }>;

      result(1.01, 1000, 100);
      const second = result(1.21, 1200, 100);
      expect(second.models).toEqual([{ model: 'claude-opus-5-5', input: 200, output: 20, costUsd: expect.closeTo(0.2, 6) }]);
      expect(second.sessionModels).toEqual({
        'claude-opus-5-5[1m]': { input: 1200, output: 120, costUsd: 1.2 },
        'claude-haiku-5-5': { input: 100, output: 10, costUsd: 0.01 },
      });
    });

    it('reports no tokens for a result without modelUsage', () => {
      const event = transformMessage(sdk({ type: 'result', subtype: 'success', duration_ms: 1, is_error: false, num_turns: 1 }), makeCtx())[0];
      expect(event).not.toHaveProperty('turnTokens');
    });
  });

  describe('stream_event messages', () => {
    it('transforms text_delta', () => {
      const events = transformMessage(
        sdk({
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } },
        }),
        makeCtx(),
      );
      expect(events).toEqual([{ type: 'partial_text', text: 'hi' }]);
    });

    it('transforms thinking_delta', () => {
      const events = transformMessage(
        sdk({
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hmm' } },
        }),
        makeCtx(),
      );
      expect(events).toEqual([{ type: 'partial_thinking', text: 'hmm' }]);
    });

    it('drops a subagent\'s stream, which would run into the main agent\'s reply', () => {
      for (const event of [
        { type: 'message_start' },
        { type: 'content_block_start', content_block: { type: 'text' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'sub' } },
      ]) {
        expect(transformMessage(sdk({ type: 'stream_event', parent_tool_use_id: 'tu-agent-123', event }), makeCtx())).toEqual([]);
      }
    });
  });

  it("marks the CLI's own words for a limit, which are no answer", () => {
    const said = (error?: string) => transformMessage(sdk({
      type: 'assistant', uuid: 'a1', parent_tool_use_id: null, ...(error ? { error } : {}),
      message: { role: 'assistant', content: [{ type: 'text', text: "You've hit your limit" }] },
    }), makeCtx());
    expect(said('rate_limit')).toEqual([{ type: 'assistant_text', text: "You've hit your limit", uuid: 'a1', limitNotice: true }]);
    expect(said()).toEqual([{ type: 'assistant_text', text: "You've hit your limit", uuid: 'a1' }]);
  });

  describe('rate_limit_event', () => {
    const limit = (info: object) => transformMessage(sdk({ type: 'rate_limit_event', rate_limit_info: info }), makeCtx());

    it('passes on the status, reset and window', () => {
      expect(limit({ status: 'rejected', resetsAt: 1_900_000_000, rateLimitType: 'five_hour', utilization: 1 })).toEqual([
        { type: 'rate_limit', status: 'rejected', resetsAt: 1_900_000_000, utilization: 1, rateLimitType: 'five_hour' },
      ]);
    });

    it('says when extra usage lets requests go on past the limit', () => {
      for (const info of [{ isUsingOverage: true }, { overageStatus: 'allowed' }, { overageStatus: 'allowed_warning' }]) {
        expect(limit({ status: 'rejected', ...info })[0]).toMatchObject({ status: 'rejected', extraUsage: true });
      }
      expect(limit({ status: 'rejected', overageStatus: 'rejected', isUsingOverage: false })[0]).not.toHaveProperty('extraUsage');
    });
  });

  describe('unknown message types', () => {
    it('returns empty array for unknown type', () => {
      const events = transformMessage(sdk({ type: 'unknown_type' }), makeCtx());
      expect(events).toEqual([]);
    });
  });
});

// ─── generateText options ───

describe('TEXT_GENERATION_OPTIONS', () => {
  it('gives the one-turn query no tools to call, so it cannot run out of turns', () => {
    expect(TEXT_GENERATION_OPTIONS.maxTurns).toBe(1);
    expect(TEXT_GENERATION_OPTIONS.tools).toEqual([]);
    // Project, user and plugin MCP servers would add tools back.
    expect(TEXT_GENERATION_OPTIONS.strictMcpConfig).toBe(true);
  });

  it('stays out of plan mode, whose reminder sends the model exploring', () => {
    expect(TEXT_GENERATION_OPTIONS.permissionMode).toBe('dontAsk');
  });

  it('loads every settings source, which can hold what the CLI needs to reach the API', () => {
    expect(TEXT_GENERATION_OPTIONS).not.toHaveProperty('settingSources');
  });
});

describe('textGenerationEnv()', () => {
  it('leaves auto memory out, and caches for 5 minutes rather than an hour', () => {
    expect(textGenerationEnv()).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_PROMPT_CACHE_TTL: '5m' });
  });

  it('does not cache a brief request, which nothing reads again', () => {
    expect(textGenerationEnv({ brief: true })).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_PROMPT_CACHING: '1' });
  });

  it('leaves the CLAUDE.md files out only when asked', () => {
    expect(textGenerationEnv({ brief: true, instructionFiles: false })).toMatchObject({ CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' });
    expect(textGenerationEnv({ brief: true, instructionFiles: true })).not.toHaveProperty('CLAUDE_CODE_DISABLE_CLAUDE_MDS');
    expect(textGenerationEnv({ brief: true })).not.toHaveProperty('CLAUDE_CODE_DISABLE_CLAUDE_MDS');
  });
});

describe('textReasoningOptions()', () => {
  const learned = (id: string, effortLevels: LearnedModel['effortLevels'], adaptiveThinking: boolean): LearnedModel =>
    ({ id, label: id, effortLevels, adaptiveThinking, fastMode: false, autoMode: false });

  it('turns thinking off for a model with no effort parameter', () => {
    expect(textReasoningOptions('claude-haiku-4-5', learned('claude-haiku-4-5', [], false))).toEqual({ thinking: { type: 'disabled' } });
  });

  it('lowers effort, and leaves thinking alone, for a model with effort levels', () => {
    // Opus 4.8 could turn thinking off, but may then reason in its reply.
    for (const id of ['claude-opus-4-8', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2']) {
      expect(textReasoningOptions(id, learned(id, ['low', 'medium', 'high', 'xhigh', 'max'], true))).toEqual({ effort: 'low' });
    }
  });

  it('sends nothing for a model the SDK has not described, and only effort with no model', () => {
    expect(textReasoningOptions('haiku')).toEqual({});
    // Claude Code's own default model may be one that always thinks.
    expect(textReasoningOptions(undefined)).toEqual({ effort: 'low' });
  });
});

describe('watchStart()', () => {
  it('says once when the CLI sends its first message, and passes every message on', async () => {
    const onStarted = vi.fn();
    const onModel = vi.fn();
    async function* messages() {
      yield sdk({ type: 'system', subtype: 'init', model: 'claude-haiku-4-5' });
      expect(onStarted).toHaveBeenCalledTimes(1);
      yield sdk({ type: 'assistant', message: { content: [] } });
      yield sdk({ type: 'result', subtype: 'success' });
    }
    const seen: string[] = [];
    for await (const m of watchStart(messages(), { onStarted, onModel })) seen.push(m.type);
    expect(seen).toEqual(['system', 'assistant', 'result']);
    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(onModel).toHaveBeenCalledWith('claude-haiku-4-5');
  });

  it('never calls them for a CLI that sent nothing', async () => {
    const onStarted = vi.fn();
    const onModel = vi.fn();
    async function* none(): AsyncGenerator<SDKMessage> { /* exited at once */ }
    for await (const _ of watchStart(none(), { onStarted, onModel })) { /* nothing */ }
    expect(onStarted).not.toHaveBeenCalled();
    expect(onModel).not.toHaveBeenCalled();
  });
});

describe('textCallUsageOf()', () => {
  it('adds up every model the request used, with its cost and time', () => {
    const result = sdk({
      type: 'result', subtype: 'success', total_cost_usd: 0.012, duration_ms: 2_300,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      modelUsage: {
        'claude-haiku-4-5-20251001': { inputTokens: 300, outputTokens: 40, cacheReadInputTokens: 100, cacheCreationInputTokens: 9_000, canonicalModel: 'claude-haiku-4-5' },
        'other': { inputTokens: 5, outputTokens: 2 },
      },
    }) as Extract<SDKMessage, { type: 'result' }>;
    expect(textCallUsageOf(result)).toEqual({
      models: ['claude-haiku-4-5', 'other'], input: 305, cacheRead: 100, cacheWrite: 9_000, output: 42, costUsd: 0.012, durationMs: 2_300,
    });
  });

  it('takes the main loop\'s usage when there is no per-model count', () => {
    const result = sdk({
      type: 'result', subtype: 'success',
      usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: null, cache_creation_input_tokens: 20 },
    }) as Extract<SDKMessage, { type: 'result' }>;
    expect(textCallUsageOf(result)).toEqual({ models: [], input: 7, cacheRead: 0, cacheWrite: 20, output: 3 });
  });
});

describe('logTextUsage()', () => {
  let spy: { mockRestore(): void } | undefined;
  afterEach(() => { spy?.mockRestore(); spy = undefined; });

  async function spyInfo() {
    const { logger } = await import('../logger.js');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    spy = info;
    return info;
  }

  it('logs what the request used when its result passes, and passes every message on', async () => {
    const info = await spyInfo();
    async function* messages() {
      yield sdk({ type: 'assistant', message: { content: [] } });
      yield sdk({ type: 'result', subtype: 'success', modelUsage: { m: { inputTokens: 10, outputTokens: 2 } } });
    }
    const seen: string[] = [];
    for await (const m of logTextUsage(messages(), 'branch name', 80)) seen.push(m.type);
    expect(seen).toEqual(['assistant', 'result']);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/^\[token-usage\] background branch name on m: 10 input tokens .* 2 output\. Grove's prompt: 80 characters/));
  });

  it('logs the last reply\'s counts when the request fails before its result', async () => {
    const info = await spyInfo();
    async function* messages(): AsyncGenerator<SDKMessage> {
      yield sdk({ type: 'assistant', message: { model: 'm', content: [], usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 100 } } });
      throw new Error('API error');
    }
    await expect((async () => { for await (const _ of logTextUsage(messages(), 'thread goal', 40)) { /* read on */ } })()).rejects.toThrow('API error');
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/^\[token-usage\] background thread goal on m: 107 input tokens .* 3 output \(ended before its result/));
  });

  it('logs a line with no counts when the reader stops before any reply', async () => {
    const info = await spyInfo();
    async function* messages(): AsyncGenerator<SDKMessage> {
      yield sdk({ type: 'system', subtype: 'init' });
      yield sdk({ type: 'assistant', message: { content: [] } });
    }
    for await (const _ of logTextUsage(messages(), 'commit message', 40)) break;
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/^\[token-usage\] background commit message: no token counts \(ended before any reply\)/));
  });
});

describe('contextBreakdownOf()', () => {
  it('keeps the parts that take room or are held back, the instruction files, and each server\'s tools', () => {
    const usage = {
      model: 'claude-opus-5-5', totalTokens: 30_000, maxTokens: 1_000_000, rawMaxTokens: 1_000_000, percentage: 3, gridRows: [], agents: [],
      categories: [
        { name: 'System prompt', tokens: 3_000, color: '', kind: 'used' },
        { name: 'MCP tools (deferred)', tokens: 9_000, color: '', kind: 'deferred' },
        { name: 'Free space', tokens: 900_000, color: '', kind: 'free' },
        { name: 'Autocompact buffer', tokens: 40_000, color: '', kind: 'buffer' },
      ],
      memoryFiles: [{ path: 'C:/repo/CLAUDE.md', type: 'Project', tokens: 3_300 }],
      mcpTools: [
        { name: 'mcp__grove-preview__preview_open', serverName: 'grove-preview', tokens: 500, isLoaded: true },
        { name: 'mcp__grove-preview__preview_eval', serverName: 'grove-preview', tokens: 700, isLoaded: false },
      ],
    } as unknown as import('@anthropic-ai/claude-agent-sdk').SDKControlGetContextUsageResponse;
    expect(contextBreakdownOf(usage, ['grove-preview'])).toEqual({
      model: 'claude-opus-5-5', totalTokens: 30_000, maxTokens: 1_000_000,
      categories: [
        { name: 'System prompt', tokens: 3_000, deferred: false },
        { name: 'MCP tools (deferred)', tokens: 9_000, deferred: true },
      ],
      memoryFiles: [{ path: 'C:/repo/CLAUDE.md', type: 'Project', tokens: 3_300 }],
      mcpServers: [{ serverName: 'grove-preview', tokens: 500, deferredTokens: 700 }],
    });
  });

  it('reads an older CLI\'s rows, which have no kind', () => {
    const usage = {
      model: 'm', totalTokens: 1, maxTokens: 2,
      categories: [
        { name: 'Messages', tokens: 1, color: '' },
        { name: 'MCP tools', tokens: 5, color: '', isDeferred: true },
        { name: 'Free space', tokens: 1, color: '' },
      ],
      memoryFiles: [], mcpTools: [],
    } as unknown as import('@anthropic-ai/claude-agent-sdk').SDKControlGetContextUsageResponse;
    expect(contextBreakdownOf(usage, []).categories).toEqual([
      { name: 'Messages', tokens: 1, deferred: false },
      { name: 'MCP tools', tokens: 5, deferred: true },
    ]);
  });
});

describe('collectGeneratedText()', () => {
  async function* stream(...messages: object[]) {
    for (const m of messages) yield sdk(m);
  }
  const reply = (text: string, extra: object = {}) =>
    ({ type: 'assistant', message: { content: [{ type: 'text', text }] }, parent_tool_use_id: null, ...extra });

  it('joins the reply text and ignores other messages', async () => {
    await expect(collectGeneratedText(stream(
      { type: 'system', subtype: 'init' },
      reply('fix: '),
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'handle nulls' }] } },
      { type: 'result', subtype: 'success', is_error: false },
    ))).resolves.toBe('fix: handle nulls');
  });

  it('throws the notice when the API refused the request, so it never reads as the reply', async () => {
    await expect(collectGeneratedText(stream(
      reply("You've hit your limit · resets 3pm", { error: 'rate_limit' }),
      { type: 'result', subtype: 'success', is_error: true },
    ))).rejects.toThrow("You've hit your limit · resets 3pm");
  });

  it('names the error when the notice has no text', async () => {
    await expect(collectGeneratedText(stream({ type: 'assistant', message: { content: [] }, error: 'overloaded' })))
      .rejects.toThrow('Claude Code reported an error: overloaded');
  });

  it('says where to fix a rejected sign-in', async () => {
    await expect(collectGeneratedText(stream(reply('Invalid API key · Fix external API key', { error: 'authentication_failed' })), 'Check account X'))
      .rejects.toThrow('Check account X');
  });

  it('keeps a reply cut short at the output limit', async () => {
    await expect(collectGeneratedText(stream(reply('feat: add', { error: 'max_output_tokens' })))).resolves.toBe('feat: add');
  });
});

// ─── limitHook (Grove's limits, before each tool call) ───

describe('limitHook()', () => {
  const input: HookInput = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {}, tool_use_id: 'tu_1', session_id: 's', transcript_path: '', cwd: '' };
  const signal = new AbortController().signal;

  it('lets the call go ahead with no decision while no limit is reached', async () => {
    const before = vi.fn().mockResolvedValue('continue');
    await expect(limitHook(before)(input, 'tu_1', { signal })).resolves.toEqual({});
    // With the signal that says Claude Code stopped waiting for the call.
    expect(before).toHaveBeenCalledWith({ toolName: 'Bash', toolUseId: 'tu_1' }, signal);
  });

  it('denies the call when the user stops at a limit', async () => {
    const out = await limitHook(vi.fn().mockResolvedValue('stop'))(input, 'tu_1', { signal });
    expect(out).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: TURN_STOPPED_REASON },
    });
  });

  it('ignores other hook events', async () => {
    const before = vi.fn();
    await expect(limitHook(before)({ ...input, hook_event_name: 'PostToolUse' } as HookInput, 'tu_1', { signal })).resolves.toEqual({});
    expect(before).not.toHaveBeenCalled();
  });
});

// ─── userMessageContent (what the SDK is sent for a prompt) ───

describe('userMessageContent()', () => {
  function file(over: Partial<MessageFile> = {}): MessageFile {
    return { name: 'logs.zip', mediaType: 'application/zip', data: 'UEsD', path: 'C:\\att\\b.zip', size: 10, ...over };
  }

  it('is the plain text when nothing is attached', () => {
    expect(userMessageContent({ text: 'hello' })).toBe('hello');
  });

  it('puts images ahead of the text', () => {
    expect(userMessageContent({ text: 'look', images: [{ data: 'iVBOR', mediaType: 'image/png', name: 'a.png' }] })).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } },
      { type: 'text', text: 'look' },
    ]);
  });

  it('sends an image with nothing typed as the image alone, with no empty text block', () => {
    expect(userMessageContent({ text: '', images: [{ data: 'iVBOR', mediaType: 'image/png', name: 'a.png' }] })).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } },
    ]);
  });

  it('gives files with nothing typed as the note alone', () => {
    const content = userMessageContent({ text: '', files: [file()] });
    expect(content).toMatch(/^<attached_files>\n[\s\S]*<\/attached_files>$/);
  });

  it('gives other files by path in a note ahead of the text', () => {
    const content = userMessageContent({ text: 'what failed?', files: [file()] });
    expect(typeof content).toBe('string');
    expect(content).toMatch(/^<attached_files>\n/);
    expect(content).toContain('<file name="logs.zip" type="application/zip" size="10" path="C:\\att\\b.zip" />');
    expect(content).toMatch(/<\/attached_files>\n\nwhat failed\?$/);
  });

  it('gives a PDF by path too, never as a document block', () => {
    const content = userMessageContent({ text: 'summarise', files: [file({ name: 'spec.pdf', mediaType: 'application/pdf' })] });
    expect(typeof content).toBe('string');
    expect(content).toContain('<file name="spec.pdf" type="application/pdf"');
  });

  it('puts the note in the text block when images are attached too', () => {
    const content = userMessageContent({
      text: 'go',
      images: [{ data: 'iVBOR', mediaType: 'image/png', name: 'a.png' }],
      files: [file({ name: 'a.mp3', mediaType: 'audio/mpeg' })],
    }) as Array<Record<string, unknown>>;
    expect(content.map((b) => b.type)).toEqual(['image', 'text']);
    expect(content[1].text).toContain('<file name="a.mp3" type="audio/mpeg"');
    expect(content[1].text).toMatch(/\n\ngo$/);
  });
});

// ─── sandboxDecision (Claude's checks in the shared tool policy) ───

describe('sandboxDecision()', () => {
  it('has nothing to say without a sandbox', () => {
    expect(sandboxDecision('Bash', { sandbox: null })).toBeNull();
  });

  it('runs Bash without a prompt only when the sandbox opts in', () => {
    expect(sandboxDecision('Bash', { sandbox: { autoAllowBashIfSandboxed: true } })).toEqual({ behavior: 'allow' });
    expect(sandboxDecision('Bash', { sandbox: { autoAllowBashIfSandboxed: false } })).toBeNull();
    expect(sandboxDecision('Write', { sandbox: { autoAllowBashIfSandboxed: true } })).toBeNull();
  });
});

describe('conversation titles', () => {
  it("lists only the thread's own folder, so the SDK starts no git", () => {
    // includeWorktrees would have the SDK run `git worktree list` from the
    // main process; programmatic sessions are Grove's own.
    expect(titleListOptions('C:\\wt\\a1')).toEqual({ dir: 'C:\\wt\\a1', includeWorktrees: false, includeProgrammatic: true });
  });

  it("takes the session's own title, tidied", () => {
    const sessions = [
      { sessionId: 'other', summary: 'x', lastModified: 2, customTitle: 'Not this one' },
      { sessionId: 'prov-1', summary: 'Fix the login', lastModified: 1, customTitle: '  Fix the\n login   redirect ' },
    ];
    expect(titleFromSessions(sessions, 'prov-1')).toBe('Fix the login redirect');
  });

  it('has no title for a session without one, or one not listed', () => {
    // `summary` falls back to prompt text, which Grove names threads from itself.
    expect(titleFromSessions([{ sessionId: 'prov-1', summary: 'Fix the login', lastModified: 1 }], 'prov-1')).toBeNull();
    expect(titleFromSessions([{ sessionId: 'prov-1', summary: '', lastModified: 1, customTitle: '   ' }], 'prov-1')).toBeNull();
    expect(titleFromSessions([], 'prov-1')).toBeNull();
  });
});
