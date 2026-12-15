import type { ContextBreakdown, TextCallUsage } from './adapters/types.js';

/**
 * Lines for the app log (grove-bench.log) that say where tokens go, each
 * tagged [token-usage] so they can be picked out: each background request
 * (commit messages, memory saves...) and, for a new conversation, what the
 * thread's context holds after its first turn, before it grows.
 */

const TAG = '[token-usage]';

const count = (n: number) => Math.round(n).toLocaleString('en-US');

/** A rough token count for text: about 4 characters a token is a common
 *  rule of thumb for English. Code and other languages differ, so this only
 *  says whether a request read much more than Grove sent. */
const roughTokens = (chars: number) => Math.round(chars / 4);

/**
 * One line for a background request: what it was for, the tokens it used
 * and how long the prompt Grove sent was. Input far above the prompt's rough
 * token count is text Grove didn't send: the agent's own instructions and
 * whatever settings and instruction files it loaded. `u` is null when the
 * agent reported no counts; `note` says why the counts may be short (the
 * request failed or was stopped before it ended).
 */
export function textCallUsageLine(purpose: string, promptChars: number, u: TextCallUsage | null, note?: string): string {
  const prompt = `. Grove's prompt: ${count(promptChars)} characters (roughly ${count(roughTokens(promptChars))} tokens)`;
  if (!u) return `${TAG} background ${purpose}: no token counts${note ? ` (${note})` : ''}${prompt}`;
  const input = u.input + u.cacheRead + u.cacheWrite;
  return `${TAG} background ${purpose}`
    + (u.models.length > 0 ? ` on ${u.models.join(', ')}` : '')
    + `: ${count(input)} input tokens${u.noCacheSplit ? '' : ` (${count(u.cacheWrite)} written to cache, ${count(u.cacheRead)} read from cache)`}, ${count(u.output)} output`
    + (u.costUsd !== undefined ? `, $${u.costUsd.toFixed(4)}` : '')
    + (u.durationMs !== undefined ? `, ${(u.durationMs / 1000).toFixed(1)} s` : '')
    + (note ? ` (${note})` : '')
    + prompt;
}

/** A part of Grove's own addition to the system prompt (session-config.ts),
 *  by size. */
export interface PromptPartSize {
  name: string;
  chars: number;
}

/** The size of each part, for contextBreakdownLines. */
export function promptPartSizes(parts: ReadonlyArray<{ name: string; text: string }>): PromptPartSize[] {
  return parts.map((p) => ({ name: p.name, chars: p.text.length }));
}

/**
 * The lines for what a new conversation's context held after its first
 * turn: the agent's parts (system prompt, tools, instruction files,
 * messages), each MCP server's tools, and the size of each part Grove adds
 * to the system prompt. Each is logged on its own and carries the tag and
 * the thread, so a search for the tag finds all of them.
 */
export function contextBreakdownLines(thread: string, b: ContextBreakdown, groveParts: readonly PromptPartSize[]): string[] {
  const head = `${TAG} thread ${thread}:`;
  const lines = [`${head} new conversation's context after its first turn on ${b.model}: ${count(b.totalTokens)} of ${count(b.maxTokens)} tokens`];
  for (const c of b.categories) {
    if (c.tokens > 0) lines.push(`${head} - ${c.name}: ${count(c.tokens)}${c.deferred ? ' (held back, not in the context)' : ''}`);
  }
  if (b.memoryFiles.length > 0) {
    lines.push(`${head} - instruction files: ${b.memoryFiles.map((f) => `${f.path} (${f.type}) ${count(f.tokens)}`).join('; ')}`);
  }
  const servers = [...b.mcpServers].sort((x, y) => (y.tokens + y.deferredTokens) - (x.tokens + x.deferredTokens));
  if (servers.length > 0) {
    lines.push(`${head} - MCP servers: ${servers.map((s) => `${s.serverName} ${count(s.tokens)}${s.deferredTokens > 0 ? ` (+${count(s.deferredTokens)} held back)` : ''}`).join('; ')}`);
  }
  if (groveParts.length > 0) {
    lines.push(`${head} - Grove's system prompt addition: ${groveParts.map((p) => `${p.name} ${count(p.chars)} chars`).join('; ')}`);
  }
  return lines;
}
