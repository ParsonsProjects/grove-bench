import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AgentEvent, GroveBenchSettings } from '../shared/types.js';
import type { DailySpend } from './app-state.js';

const saved = vi.hoisted(() => ({ value: null as DailySpend | null }));
vi.mock('./app-state.js', () => ({
  loadDailySpend: () => saved.value,
  saveDailySpend: (spend: DailySpend) => { saved.value = spend; },
}));

import {
  limitUsage, addSpend, backgroundAgents, beforeToolUse, cancelLimit, limitsFromHistory, promptSent, respondToLimit, savedThreadLimits, todaySpend, toolCallSeen,
  turnActive, turnElapsedMs, turnEnded, turnSpend, turnStopped, whileAsleep, whileWaiting, type LimitGateContext, type SessionLimits,
} from './session-limits.js';

const MIN = 60_000;

function settings(over: Partial<GroveBenchSettings> = {}): GroveBenchSettings {
  return { dailySpendLimitUsd: 0, threadSpendLimitUsd: 0, turnToolCallLimit: 0, turnMinutesLimit: 0, ...over } as GroveBenchSettings;
}

/** `sessionCostUsd` null: a result from before costs were per turn. */
function result(totalCostUsd: number, sessionCostUsd: number | null = totalCostUsd): AgentEvent {
  return { type: 'result', subtype: 'success', isError: false, totalCostUsd, ...(sessionCostUsd !== null ? { sessionCostUsd } : {}) };
}

function gate(limits: SessionLimits, over: Partial<GroveBenchSettings>, now = () => Date.now()) {
  const events: AgentEvent[] = [];
  const stopTurn = vi.fn();
  const ctx: LimitGateContext = { limits, settings: settings(over), emit: (e) => events.push(e), stopTurn, now };
  return { ctx, events, stopTurn };
}

beforeEach(() => {
  saved.value = null;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 11, 12, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('spend', () => {
  it('counts a turn only when it came with a running total', () => {
    expect(turnSpend(result(0.4))).toBe(0.4);
    // Before costs were per turn, Claude Code's figure was the running total.
    expect(turnSpend(result(3, null))).toBe(0);
    expect(turnSpend({ type: 'status', message: 'x' })).toBe(0);
  });

  it('keeps a saved total that turns cut from the history still count toward', () => {
    expect(limitsFromHistory([result(0.5, 0.5)], { spendUsd: 3 }).threadSpendUsd).toBe(3);
    // A save that missed the last turn doesn't lower it.
    expect(limitsFromHistory([result(0.5, 0.5), result(0.25, 0.75)], { spendUsd: 0.5 }).threadSpendUsd).toBeCloseTo(0.75);
    expect(limitsFromHistory([], undefined).threadSpendUsd).toBe(0);
  });

  it('adds up the tokens results report, and keeps saved ones a cut took from the history', () => {
    const r = (input: number, output: number): AgentEvent => ({ type: 'result', subtype: 'success', isError: false, turnTokens: { input, output } });
    expect(limitsFromHistory([r(100, 10), r(50, 5), result(0.1, 0.1)]).threadTokens).toEqual({ input: 150, output: 15 });
    expect(limitsFromHistory([r(100, 10)], { spendUsd: 0, tokens: { input: 900, output: 40 } }).threadTokens).toEqual({ input: 900, output: 40 });

    const limits = limitsFromHistory([]);
    turnEnded(limits, r(70, 7));
    expect(limits.threadTokens).toEqual({ input: 70, output: 7 });
    expect(savedThreadLimits(limits)).toEqual({ spendUsd: 0, tokens: { input: 70, output: 7 } });
  });

  it('keeps a saved allowance past the spend limit too', () => {
    expect(limitsFromHistory([], { spendUsd: 12, allowanceUsd: 22 }).threadAllowanceUsd).toBe(22);
    // A later Continue still in the history goes further.
    const later: AgentEvent = { type: 'limit_resolved', requestId: 'a', limit: 'threadSpend', decision: 'continue', allowance: 30 };
    expect(limitsFromHistory([later], { spendUsd: 12, allowanceUsd: 22 }).threadAllowanceUsd).toBe(30);
    expect(limitsFromHistory([], { spendUsd: 12 }).threadAllowanceUsd).toBeNull();
  });

  it('saves a live thread\'s spend, and its allowance once it has one', () => {
    const limits = limitsFromHistory([result(0.5, 0.5)]);
    expect(savedThreadLimits(limits)).toEqual({ spendUsd: 0.5 });
    limits.threadAllowanceUsd = 2;
    expect(savedThreadLimits(limits)).toEqual({ spendUsd: 0.5, allowanceUsd: 2 });
  });

  it('rebuilds a thread\'s spend and allowance from its history', () => {
    const limits = limitsFromHistory([
      result(3, null),
      result(0.5, 3.5),
      { type: 'limit_resolved', requestId: 'a', limit: 'threadSpend', decision: 'continue', allowance: 10 },
      result(0.25, 3.75),
    ]);
    expect(limits.threadSpendUsd).toBeCloseTo(0.75);
    expect(limits.threadAllowanceUsd).toBe(10);
  });

  it('adds each turn to the thread and to today', () => {
    const limits = limitsFromHistory([]);
    turnEnded(limits, result(0.5));
    turnEnded(limits, result(0.25, 0.75));
    expect(limits.threadSpendUsd).toBeCloseTo(0.75);
    expect(todaySpend().usd).toBeCloseTo(0.75);
  });

  it('counts a turn cut short toward spend, and leaves the turn to whoever ends the agent', () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    toolCallSeen(limits, 't1');
    backgroundAgents(limits, true);
    const before = { ...limits, turn: { ...limits.turn } };
    addSpend(limits, result(0.5));
    expect(limits).toEqual({ ...before, threadSpendUsd: 0.5 });
    expect(todaySpend().usd).toBeCloseTo(0.5);
  });

  it('starts today\'s spend again at local midnight', () => {
    turnEnded(limitsFromHistory([]), result(2));
    vi.setSystemTime(new Date(2026, 9, 12, 0, 5));
    expect(todaySpend()).toEqual({ usd: 0, allowanceUsd: null });
  });
});

describe('turn time', () => {
  it('leaves out time spent waiting on the user', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    vi.advanceTimersByTime(2 * MIN);
    let answer!: () => void;
    const waiting = whileWaiting(limits, new Promise<void>((r) => { answer = r; }));
    vi.advanceTimersByTime(10 * MIN);
    expect(turnElapsedMs(limits.turn!)).toBe(2 * MIN);
    answer();
    await waiting;
    vi.advanceTimersByTime(MIN);
    expect(turnElapsedMs(limits.turn!)).toBe(3 * MIN);
  });

  it('leaves out time the PC was asleep, a permission waiting through it or not', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    vi.advanceTimersByTime(2 * MIN);
    let wake = whileAsleep(limits);
    vi.advanceTimersByTime(9 * 60 * MIN);
    wake();
    expect(turnElapsedMs(limits.turn!)).toBe(2 * MIN);

    let answer!: () => void;
    const waiting = whileWaiting(limits, new Promise<void>((r) => { answer = r; }));
    wake = whileAsleep(limits);
    vi.advanceTimersByTime(60 * MIN);
    wake();
    vi.advanceTimersByTime(5 * MIN);
    answer();
    await waiting;
    vi.advanceTimersByTime(MIN);
    expect(turnElapsedMs(limits.turn!)).toBe(3 * MIN);
  });
});

describe('beforeToolUse', () => {
  it('lets calls through while no limit is reached', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    const { ctx, events } = gate(limits, { turnToolCallLimit: 2 });
    await expect(beforeToolUse(ctx, 't1')).resolves.toBe('continue');
    await expect(beforeToolUse(ctx, 't2')).resolves.toBe('continue');
    expect(events).toEqual([]);
  });

  it('pauses past the tool call limit and goes on after Continue', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    const { ctx, events, stopTurn } = gate(limits, { turnToolCallLimit: 2 });
    await beforeToolUse(ctx, 't1');
    await beforeToolUse(ctx, 't2');
    const third = beforeToolUse(ctx, 't3');
    expect(events[0]).toMatchObject({ type: 'limit_request', limit: 'turnToolCalls', used: 2, reachedAt: 2, nextAllowance: 4 });
    const requestId = (events[0] as Extract<AgentEvent, { type: 'limit_request' }>).requestId;
    expect(respondToLimit(limits, requestId, 'continue')).toBe(true);
    await expect(third).resolves.toBe('continue');
    expect(events[1]).toMatchObject({ type: 'limit_resolved', requestId, decision: 'continue', allowance: 4 });
    await expect(beforeToolUse(ctx, 't4')).resolves.toBe('continue');
    expect(stopTurn).not.toHaveBeenCalled();
  });

  it('asks once for calls made side by side', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    const { ctx, events } = gate(limits, { turnToolCallLimit: 1 });
    await beforeToolUse(ctx, 't1');
    const a = beforeToolUse(ctx, 't2');
    const b = beforeToolUse(ctx, 't3');
    expect(events.filter((e) => e.type === 'limit_request')).toHaveLength(1);
    respondToLimit(limits, (events[0] as { requestId: string }).requestId, 'stop');
    await expect(a).resolves.toBe('stop');
    await expect(b).resolves.toBe('stop');
  });

  it('takes the question back once the agent waits for none of the calls it held', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    const { ctx, events, stopTurn } = gate(limits, { turnToolCallLimit: 1 });
    await beforeToolUse(ctx, 't1');
    // Two subagents' calls, stopped one after the other.
    const [first, second] = [new AbortController(), new AbortController()];
    const a = beforeToolUse(ctx, 't2', first.signal);
    const b = beforeToolUse(ctx, 't3', second.signal);
    first.abort();
    await expect(a).resolves.toBe('stop');
    expect(events.map((e) => e.type)).toEqual(['limit_request']);
    second.abort();
    await expect(b).resolves.toBe('stop');
    expect(events[1]).toMatchObject({ type: 'limit_resolved', decision: 'stop', reason: 'withdrawn' });
    // The thread goes on: its next call asks again, whatever stops late.
    expect(stopTurn).not.toHaveBeenCalled();
    expect(limits.stopped).toBe(false);
    const next = beforeToolUse(ctx, 't4');
    expect(events[2]).toMatchObject({ type: 'limit_request' });
    respondToLimit(limits, (events[2] as { requestId: string }).requestId, 'continue');
    await expect(next).resolves.toBe('continue');
  });

  it('stops the turn when the user stops, and refuses its later calls', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    const { ctx, events, stopTurn } = gate(limits, { threadSpendLimitUsd: 1 });
    limits.threadSpendUsd = 1.5;
    const call = beforeToolUse(ctx, 't1');
    expect(events[0]).toMatchObject({ type: 'limit_request', limit: 'threadSpend' });
    respondToLimit(limits, (events[0] as { requestId: string }).requestId, 'stop');
    await expect(call).resolves.toBe('stop');
    expect(stopTurn).toHaveBeenCalledOnce();
    await expect(beforeToolUse(ctx, 't2')).resolves.toBe('stop');
    // The next prompt lifts it (and the limit asks again).
    promptSent(limits);
    void beforeToolUse(ctx, 't3');
    expect(events.filter((e) => e.type === 'limit_request')).toHaveLength(2);
  });

  it('keeps a thread\'s spend allowance after Continue', async () => {
    const limits = limitsFromHistory([]);
    const { ctx, events } = gate(limits, { threadSpendLimitUsd: 1 });
    limits.threadSpendUsd = 1.2;
    const call = beforeToolUse(ctx, 't1');
    respondToLimit(limits, (events[0] as { requestId: string }).requestId, 'continue');
    await call;
    expect(limits.threadAllowanceUsd).toBeCloseTo(2.2);
    expect(events[1]).toMatchObject({ type: 'limit_resolved', limit: 'threadSpend', allowance: 2.2, setting: 1 });
    // Opened again, from its history or what was saved
    for (const again of [limitsFromHistory(events), limitsFromHistory([], savedThreadLimits(limits))]) expect(limitUsage(again)).toMatchObject({ threadAllowanceUsd: 2.2, threadAllowedAt: 1 });
  });

  it('saves the daily allowance for every thread after Continue', async () => {
    turnEnded(limitsFromHistory([]), result(21));
    const limits = limitsFromHistory([]);
    const { ctx, events } = gate(limits, { dailySpendLimitUsd: 20 });
    const call = beforeToolUse(ctx, 't1');
    expect(events[0]).toMatchObject({ limit: 'dailySpend', used: 21, reachedAt: 20, nextAllowance: 41 });
    respondToLimit(limits, (events[0] as { requestId: string }).requestId, 'continue');
    await call;
    expect(todaySpend()).toEqual({ usd: 21, allowanceUsd: 41, allowedAt: 20 });
    const other = limitsFromHistory([]);
    await expect(beforeToolUse(gate(other, { dailySpendLimitUsd: 20 }).ctx, 'u1')).resolves.toBe('continue');
  });

  const ask = (events: AgentEvent[], i = 0) => (events[i] as { requestId: string }).requestId;

  it('asked before midnight and answered after it, goes on without an allowance for the new day', async () => {
    vi.setSystemTime(new Date(2026, 9, 11, 23, 50));
    turnEnded(limitsFromHistory([]), result(5.2));
    const limits = limitsFromHistory([]);
    const { ctx, events } = gate(limits, { dailySpendLimitUsd: 5 });
    const call = beforeToolUse(ctx, 't1');
    vi.setSystemTime(new Date(2026, 9, 12, 0, 5));
    respondToLimit(limits, ask(events), 'continue');
    await expect(call).resolves.toBe('continue');
    expect(events[1]).toMatchObject({ type: 'limit_resolved', decision: 'continue' });
    expect(events[1]).not.toHaveProperty('allowance');
    expect(todaySpend()).toEqual({ usd: 0, allowanceUsd: null });
    // The new day's own limit holds, and Continue past it counts from there.
    turnEnded(limitsFromHistory([]), result(6));
    void beforeToolUse(ctx, 't2');
    expect(events[2]).toMatchObject({ type: 'limit_request', used: 6, reachedAt: 5 });
    respondToLimit(limits, ask(events, 2), 'continue');
    expect(todaySpend()).toMatchObject({ usd: 6, allowanceUsd: 11 });
  });

  it('counts a daily allowance from what every thread has spent when it is answered', async () => {
    turnEnded(limitsFromHistory([]), result(5));
    const [a, b] = [limitsFromHistory([]), limitsFromHistory([])];
    const [first, second] = [gate(a, { dailySpendLimitUsd: 5 }), gate(b, { dailySpendLimitUsd: 5 })];
    const calls = [beforeToolUse(first.ctx, 'a1'), beforeToolUse(second.ctx, 'b1')];
    // Another thread's turn ends while both wait.
    turnEnded(limitsFromHistory([]), result(5.5));
    respondToLimit(a, ask(first.events), 'continue');
    expect(todaySpend().allowanceUsd).toBe(15.5);
    respondToLimit(b, ask(second.events), 'continue');
    await Promise.all(calls);
    expect(todaySpend().allowanceUsd).toBe(15.5);
    await expect(beforeToolUse(first.ctx, 'a2')).resolves.toBe('continue');
  });

  it('gives another round of the limit as it is set when answered', async () => {
    const limits = limitsFromHistory([]);
    limits.threadSpendUsd = 5.5;
    const { ctx, events } = gate(limits, { threadSpendLimitUsd: 5 });
    const call = beforeToolUse(ctx, 't1');
    Object.assign(ctx.settings, { threadSpendLimitUsd: 2 });
    respondToLimit(limits, ask(events), 'continue');
    await call;
    expect(events[1]).toMatchObject({ allowance: 7.5, setting: 2 });
    await expect(beforeToolUse(ctx, 't2')).resolves.toBe('continue');
  });

  it('gives no allowance past a limit turned off while it asked', async () => {
    const limits = limitsFromHistory([]);
    limits.threadSpendUsd = 5.5;
    const { ctx, events } = gate(limits, { threadSpendLimitUsd: 5 });
    const call = beforeToolUse(ctx, 't1');
    Object.assign(ctx.settings, { threadSpendLimitUsd: 0 });
    respondToLimit(limits, ask(events), 'continue');
    await expect(call).resolves.toBe('continue');
    expect(events[1]).not.toHaveProperty('allowance');
    expect(limits.threadAllowanceUsd).toBeNull();
  });

  it('pauses a turn that has run too long, and the pause doesn\'t count toward it', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    const { ctx, events } = gate(limits, { turnMinutesLimit: 10 });
    vi.advanceTimersByTime(11 * MIN);
    const call = beforeToolUse(ctx, 't1');
    expect(events[0]).toMatchObject({ limit: 'turnMinutes', used: 11, reachedAt: 10, nextAllowance: 21 });
    vi.advanceTimersByTime(5 * MIN);
    respondToLimit(limits, (events[0] as { requestId: string }).requestId, 'continue');
    await call;
    vi.advanceTimersByTime(9 * MIN);
    await expect(beforeToolUse(ctx, 't2')).resolves.toBe('continue');
  });

  it('stops the turn when nobody answers in time', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    const { ctx, events, stopTurn } = gate(limits, { turnToolCallLimit: 1 });
    await beforeToolUse(ctx, 't1');
    const call = beforeToolUse(ctx, 't2');
    vi.advanceTimersByTime(30 * MIN);
    await expect(call).resolves.toBe('stop');
    expect(events[1]).toMatchObject({ type: 'limit_resolved', decision: 'stop', reason: 'timeout' });
    expect(stopTurn).toHaveBeenCalledOnce();
  });

  it('settles a waiting question when the turn stops some other way, without stopping it again', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    const { ctx, events, stopTurn } = gate(limits, { turnToolCallLimit: 1 });
    await beforeToolUse(ctx, 't1');
    const call = beforeToolUse(ctx, 't2');
    cancelLimit(limits);
    await expect(call).resolves.toBe('stop');
    expect(events[1]).toMatchObject({ type: 'limit_resolved', decision: 'stop' });
    expect(stopTurn).not.toHaveBeenCalled();
    expect(respondToLimit(limits, (events[0] as { requestId: string }).requestId, 'continue')).toBe(false);
  });

  it('counts calls toward a turn the agent started by itself', async () => {
    const limits = limitsFromHistory([]);
    turnActive(limits);
    const { ctx, events } = gate(limits, { turnToolCallLimit: 1 });
    await beforeToolUse(ctx, 't1');
    void beforeToolUse(ctx, 't2');
    expect(events[0]).toMatchObject({ type: 'limit_request', limit: 'turnToolCalls' });
  });

  it('a new turn starts the tool call count again', async () => {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    const { ctx, events } = gate(limits, { turnToolCallLimit: 1 });
    await beforeToolUse(ctx, 't1');
    turnEnded(limits, result(0.1));
    promptSent(limits);
    await expect(beforeToolUse(ctx, 't2')).resolves.toBe('continue');
    expect(events).toEqual([]);
  });
});

describe("a turn's background agents", () => {
  /** A turn that made one tool call and left a background agent running. */
  function agentLeftRunning(over: Partial<GroveBenchSettings>) {
    const limits = limitsFromHistory([]);
    promptSent(limits);
    toolCallSeen(limits, 'agent');
    backgroundAgents(limits, true);
    turnEnded(limits, result(0.1));
    return { limits, ...gate(limits, over) };
  }

  it('count their tool calls toward the turn once it has ended', async () => {
    const { ctx, events } = agentLeftRunning({ turnToolCallLimit: 2 });
    await expect(beforeToolUse(ctx, 's1')).resolves.toBe('continue');
    void beforeToolUse(ctx, 's2');
    expect(events[0]).toMatchObject({ type: 'limit_request', limit: 'turnToolCalls', used: 2 });
  });

  it('keep its clock going, and a turn that reports on them carries both on', async () => {
    const { ctx, events, limits } = agentLeftRunning({ turnMinutesLimit: 10, turnToolCallLimit: 3 });
    vi.advanceTimersByTime(6 * MIN);
    await beforeToolUse(ctx, 's1');
    // Finished: until the agent takes it up, nothing is at work.
    backgroundAgents(limits, false);
    vi.advanceTimersByTime(60 * MIN);
    turnActive(limits);
    expect(turnElapsedMs(limits.turn!)).toBe(6 * MIN);
    await beforeToolUse(ctx, 'm1');
    void beforeToolUse(ctx, 'm2');
    expect(events[0]).toMatchObject({ limit: 'turnToolCalls', used: 3 });
    respondToLimit(limits, (events[0] as { requestId: string }).requestId, 'continue');
    // The user's next prompt starts from nothing.
    turnEnded(limits, result(0.1));
    promptSent(limits);
    expect(limits.turn!.toolIds.size).toBe(0);
  });

  it('carry on with one that finished as the turn did', () => {
    const { limits } = agentLeftRunning({});
    turnActive(limits);
    backgroundAgents(limits, false);
    turnEnded(limits, result(0.1));
    vi.advanceTimersByTime(MIN);
    turnActive(limits);
    expect(limits.turn).toMatchObject({ ended: false, toolIds: new Set(['agent']) });
    expect(turnElapsedMs(limits.turn!)).toBe(0);
    // None ran in that one: nothing is left to report on.
    turnEnded(limits, result(0.1));
    expect(limits.turn).toBeNull();
  });

  it('count toward the new turn once the user sends a prompt', async () => {
    const { ctx, events, limits } = agentLeftRunning({ turnMinutesLimit: 10, turnToolCallLimit: 1 });
    vi.advanceTimersByTime(9 * MIN);
    promptSent(limits);
    vi.advanceTimersByTime(5 * MIN);
    await expect(beforeToolUse(ctx, 's1')).resolves.toBe('continue');
    void beforeToolUse(ctx, 's2');
    expect(events[0]).toMatchObject({ limit: 'turnToolCalls', used: 1 });
    // A prompt doesn't answer the question about them.
    turnEnded(limits, result(0.1));
    promptSent(limits);
    expect(limits.turn!.toolIds.size).toBe(2);
  });

  it('stay refused after a stop, with the turn that reports on them, until the next prompt', async () => {
    const { ctx, events, limits, stopTurn } = agentLeftRunning({ turnToolCallLimit: 1 });
    const held = beforeToolUse(ctx, 's1');
    vi.advanceTimersByTime(30 * MIN);
    await expect(held).resolves.toBe('stop');
    expect(events[1]).toMatchObject({ type: 'limit_resolved', reason: 'timeout' });
    expect(stopTurn).toHaveBeenCalledOnce();
    await expect(beforeToolUse(ctx, 's2')).resolves.toBe('stop');
    backgroundAgents(limits, false);
    turnActive(limits);
    await expect(beforeToolUse(ctx, 'm1')).resolves.toBe('stop');
    promptSent(limits);
    expect(limits.stopped).toBe(false);
  });

  it('count on after Stop, which leaves them running', async () => {
    const { ctx, events, limits } = agentLeftRunning({ turnToolCallLimit: 2 });
    turnActive(limits);
    turnStopped(limits);
    turnEnded(limits, result(0.1));
    await beforeToolUse(ctx, 's1');
    void beforeToolUse(ctx, 's2');
    expect(events[0]).toMatchObject({ limit: 'turnToolCalls', used: 2 });
  });
});
