/** Token counts for the status bar: 1234 -> "1.2k", 1500000 -> "1.5M". */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
  return String(n);
}

const DEFAULT_WINDOW = 200_000;
const LARGE_WINDOW = 1_000_000;

/** A model id without its date ("-20251001"). */
const undated = (id: string): string => id.replace(/-\d{8}(?=\[|$)/, '');

/**
 * The context window to measure a thread on `model` against. `reported`: the
 * one its latest result named, and for which model. After a change of model
 * that is the old one's until the next result, so the new one's known size
 * (`options`, the agent's models) counts instead. With no size known, the
 * reported one stays.
 */
export function contextWindowFor(
  model: string,
  reported: { size: number; model?: string } | undefined,
  options: readonly { value: string; contextWindow?: number }[],
): number {
  if (reported?.model && undated(reported.model) === undated(model)) return reported.size;
  const known = options.find((o) => o.value === model) ?? options.find((o) => undated(o.value) === undated(model));
  return known?.contextWindow ?? (model.endsWith('[1m]') ? LARGE_WINDOW : reported?.size ?? DEFAULT_WINDOW);
}

export interface ContextUsage {
  usedTokens: number;
  freeTokens: number;
  /** 0 to 100. */
  usedPercent: number;
}

/**
 * How full the context window is. The API's input_tokens counts only what
 * was not served from the cache, so the total adds cache reads and writes.
 */
export function contextUsage(
  usage: { inputTokens: number; cacheReadTokens: number; cacheCreationTokens: number },
  contextWindow: number,
): ContextUsage {
  const usedTokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheCreationTokens;
  return {
    usedTokens,
    freeTokens: Math.max(0, contextWindow - usedTokens),
    usedPercent: Math.min((usedTokens / contextWindow) * 100, 100),
  };
}
