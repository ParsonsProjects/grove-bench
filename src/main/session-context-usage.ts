import type { AgentEvent, ThreadContextUsage } from '../shared/types.js';

/**
 * What a thread's context meter shows (ThreadContextUsage), kept by main as
 * the agent reports it. Usage events aren't logged, so this is saved with the
 * thread (worktree manifest) and read back when its pane opens.
 */

type ContextEvent = Extract<AgentEvent, { type: 'usage' | 'result' }>;

/** The figures after `event`: a usage event's counts (the window stays), or
 *  the window a result names, for the thread's `model`. Null while there are no counts yet: a result
 *  alone has none to show. */
export function nextContextUsage(prev: ThreadContextUsage | null, event: ContextEvent, model?: string | null): ThreadContextUsage | null {
  if (event.type === 'usage') {
    return {
      inputTokens: event.inputTokens,
      cacheReadTokens: event.cacheReadTokens ?? 0,
      cacheCreationTokens: event.cacheCreationTokens ?? 0,
      ...(event.noCacheSplit ? { noCacheSplit: true } : {}),
      ...(prev?.contextWindow ? { contextWindow: prev.contextWindow } : {}),
      ...(prev?.windowModel ? { windowModel: prev.windowModel } : {}),
    };
  }
  if (!prev || !event.contextWindow) return prev;
  const { windowModel: _last, ...counts } = prev;
  return { ...counts, contextWindow: event.contextWindow, ...(model ? { windowModel: model } : {}) };
}

/** Whether two snapshots say the same, so an unchanged one isn't saved again. */
export function sameContextUsage(a: ThreadContextUsage | null | undefined, b: ThreadContextUsage | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.inputTokens === b.inputTokens
    && a.cacheReadTokens === b.cacheReadTokens
    && a.cacheCreationTokens === b.cacheCreationTokens
    && !!a.noCacheSplit === !!b.noCacheSplit
    && a.contextWindow === b.contextWindow
    && a.windowModel === b.windowModel;
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** A snapshot read back from the manifest (plain JSON), or undefined when it
 *  isn't one. */
export function parseContextUsage(raw: unknown): ThreadContextUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!isCount(r.inputTokens) || !isCount(r.cacheReadTokens) || !isCount(r.cacheCreationTokens)) return undefined;
  return {
    inputTokens: r.inputTokens,
    cacheReadTokens: r.cacheReadTokens,
    cacheCreationTokens: r.cacheCreationTokens,
    ...(r.noCacheSplit === true ? { noCacheSplit: true } : {}),
    ...(isCount(r.contextWindow) && r.contextWindow > 0 ? { contextWindow: r.contextWindow } : {}),
    ...(typeof r.windowModel === 'string' && r.windowModel ? { windowModel: r.windowModel } : {}),
  };
}
