import { describe, expect, it } from 'vitest';
import { contextBreakdownLines, promptPartSizes, textCallUsageLine } from './token-usage-log.js';

describe('textCallUsageLine', () => {
  it('says what the request was for, what it read and wrote, and how long Grove\'s prompt was', () => {
    expect(textCallUsageLine('commit message', 2_000, {
      models: ['claude-haiku-4-5'], input: 300, cacheRead: 0, cacheWrite: 9_000, output: 42, costUsd: 0.01234, durationMs: 2_340,
    })).toBe('[token-usage] background commit message on claude-haiku-4-5: 9,300 input tokens (9,000 written to cache, 0 read from cache), 42 output, $0.0123, 2.3 s.'
      + " Grove's prompt: 2,000 characters (roughly 500 tokens)");
  });

  it('says why the counts may be short, or that there are none', () => {
    expect(textCallUsageLine('thread goal', 400, { models: ['m'], input: 5, cacheRead: 0, cacheWrite: 0, output: 0 }, 'ended before its result'))
      .toBe("[token-usage] background thread goal on m: 5 input tokens (0 written to cache, 0 read from cache), 0 output (ended before its result). Grove's prompt: 400 characters (roughly 100 tokens)");
    expect(textCallUsageLine('branch name', 400, null, 'stopped before any reply'))
      .toBe("[token-usage] background branch name: no token counts (stopped before any reply). Grove's prompt: 400 characters (roughly 100 tokens)");
  });

  it('leaves out what the agent didn\'t report', () => {
    expect(textCallUsageLine('memory save', 40, { models: [], input: 10, cacheRead: 0, cacheWrite: 0, output: 1 }))
      .toBe("[token-usage] background memory save: 10 input tokens (0 written to cache, 0 read from cache), 1 output. Grove's prompt: 40 characters (roughly 10 tokens)");
    // An agent with one input count: no cache figures are made up.
    expect(textCallUsageLine('memory save', 40, { models: [], input: 10, cacheRead: 0, cacheWrite: 0, output: 1, noCacheSplit: true }))
      .toBe("[token-usage] background memory save: 10 input tokens, 1 output. Grove's prompt: 40 characters (roughly 10 tokens)");
  });
});

describe('contextBreakdownLines', () => {
  it('lists the parts that take room, instruction files, MCP servers biggest first, and Grove\'s prompt parts', () => {
    const lines = contextBreakdownLines('t1', {
      model: 'claude-opus-5-5',
      totalTokens: 45_210,
      maxTokens: 1_000_000,
      categories: [
        { name: 'System prompt', tokens: 3_100, deferred: false },
        { name: 'MCP tools', tokens: 8_000, deferred: false },
        { name: 'MCP tools (deferred)', tokens: 20_000, deferred: true },
        { name: 'Custom agents', tokens: 0, deferred: false },
      ],
      memoryFiles: [{ path: 'CLAUDE.md', type: 'Project', tokens: 3_300 }],
      mcpServers: [
        { serverName: 'grove-memory', tokens: 1_500, deferredTokens: 0 },
        { serverName: 'grove-preview', tokens: 6_000, deferredTokens: 14_000 },
      ],
    }, promptPartSizes([{ name: 'path rules', text: 'x'.repeat(1_050) }, { name: 'project memory', text: 'y'.repeat(8_400) }]));
    expect(lines).toEqual([
      "[token-usage] thread t1: new conversation's context after its first turn on claude-opus-5-5: 45,210 of 1,000,000 tokens",
      '[token-usage] thread t1: - System prompt: 3,100',
      '[token-usage] thread t1: - MCP tools: 8,000',
      '[token-usage] thread t1: - MCP tools (deferred): 20,000 (held back, not in the context)',
      '[token-usage] thread t1: - instruction files: CLAUDE.md (Project) 3,300',
      '[token-usage] thread t1: - MCP servers: grove-preview 6,000 (+14,000 held back); grove-memory 1,500',
      "[token-usage] thread t1: - Grove's system prompt addition: path rules 1,050 chars; project memory 8,400 chars",
    ]);
  });

  it('is one line when there is nothing to break down', () => {
    expect(contextBreakdownLines('t2', { model: 'm', totalTokens: 0, maxTokens: 200_000, categories: [], memoryFiles: [], mcpServers: [] }, []))
      .toEqual(["[token-usage] thread t2: new conversation's context after its first turn on m: 0 of 200,000 tokens"]);
  });
});
