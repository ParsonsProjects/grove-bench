/**
 * Limits that pause a thread before its next tool call (shared/limits.ts):
 * spend per thread and per day, and tool calls and minutes per turn. The
 * agent's adapter asks before each tool call it can hold (beforeToolUse);
 * a reached limit is put to the user in the thread, and Continue lets the
 * thread go on for another round of the setting.
 *
 * Spend is what the agent reports when a turn ends, so a turn already
 * running finishes before a spend limit can catch it. Agents that report no
 * cost (most ACP agents) never reach one.
 */
import { randomUUID } from 'node:crypto';
import { PERMISSION_TIMEOUT_MINUTES } from '../shared/types.js';
import type { AgentEvent, GroveBenchSettings, TokenCounts } from '../shared/types.js';
import { limitSetting, localDay, nonNegative, reachedLimit, standsAt, type LimitUsage, type ReachedLimit } from '../shared/limits.js';
import { loadDailySpend, saveDailySpend } from './app-state.js';
import type { Emit } from './session-types.js';

const LIMIT_TIMEOUT_MS = PERMISSION_TIMEOUT_MINUTES * 60 * 1000;
const MINUTE_MS = 60_000;

export type LimitDecision = 'continue' | 'stop';

/** The turn being measured: from the prompt (or the agent's first reply,
 *  for a turn it starts itself) to its result. While background agents it
 *  started work on after that, they count toward it still, and so does the
 *  turn the agent then starts itself to report on them. */
export interface TurnLimits {
  startedAt: number;
  /** Its result has arrived, but its background agents work on, or have only
   *  just finished. */
  ended: boolean;
  /** Tool calls started this turn, by id (the gate and the event stream
   *  can each see a call first). */
  toolIds: Set<string>;
  /** Time that doesn't count, so far, in ms: spent waiting on the user, with
   *  nothing at work, or with the PC asleep. */
  waitMs: number;
  /** Such waits in progress (a permission prompt and a question can overlap). */
  waiting: number;
  waitingSince: number;
  toolAllowance: number | null;
  msAllowance: number | null;
  /** The settings those were allowed under (LimitUsage). */
  toolsAllowedAt?: number;
  minutesAllowedAt?: number;
}

/** How a limit question ended: the user answered, nobody did in time, the
 *  turn stopped some other way first, or the agent stopped waiting for every
 *  call it held (it stopped the subagent that made them). */
type LimitEnding = 'answered' | 'timeout' | 'cancelled' | 'withdrawn';

interface PendingLimit {
  requestId: string;
  reached: ReachedLimit;
  /** Tool calls waiting for the answer. */
  calls: number;
  answer: Promise<LimitDecision>;
  resolve: (decision: LimitDecision, ending: LimitEnding) => void;
}

/** One thread's limit state, kept on its ManagedSession. */
export interface SessionLimits {
  turn: TurnLimits | null;
  /** Estimated spend over the thread's life, from its results. */
  threadSpendUsd: number;
  /** Tokens over the thread's life, from its results. Kept here with the
   *  spend, though no limit counts them yet. */
  threadTokens: TokenCounts;
  /** Where the thread spend limit stands after the user continued past it. */
  threadAllowanceUsd: number | null;
  /** The setting that was allowed under (LimitUsage). */
  threadAllowedAt?: number;
  pending: PendingLimit | null;
  /** The user stopped at a limit (or didn't answer): tool calls are refused
   *  while the turn and its background agents wind down, until they end or a
   *  new prompt is sent. */
  stopped: boolean;
  /** Background agents are running (backgroundAgents). */
  agentsRunning: boolean;
  /** Some ran since the last result: the agent may start a turn to report. */
  agentsToReport: boolean;
}

/** A result that counts toward spend: its cost is this turn's own. Results
 *  from before costs were reported per turn carry no running total, and
 *  their figure can't be trusted, so they don't count. */
export function turnSpend(event: AgentEvent): number {
  if (event.type !== 'result' || event.sessionCostUsd === undefined) return 0;
  return nonNegative(event.totalCostUsd);
}

/** The tokens a result says its turn used (none when it doesn't say). */
export function turnTokens(event: AgentEvent): TokenCounts {
  if (event.type !== 'result' || !event.turnTokens) return { input: 0, output: 0 };
  return { input: nonNegative(event.turnTokens.input), output: nonNegative(event.turnTokens.output) };
}

/** A thread's spend and tokens, and how far the user let it go past its
 *  spend limit, saved in the worktree manifest: a rewind or /clear rewrites
 *  the history these are otherwise rebuilt from. */
export interface SavedThreadLimits {
  spendUsd: number;
  allowanceUsd?: number;
  allowedAt?: number;
  tokens?: TokenCounts;
}

/** What to save of a live thread's limit state. */
export function savedThreadLimits(limits: SessionLimits): SavedThreadLimits {
  const { input, output } = limits.threadTokens;
  return {
    spendUsd: limits.threadSpendUsd,
    ...(limits.threadAllowanceUsd !== null ? { allowanceUsd: limits.threadAllowanceUsd } : {}),
    ...(limits.threadAllowedAt !== undefined ? { allowedAt: limits.threadAllowedAt } : {}),
    ...(input > 0 || output > 0 ? { tokens: { input, output } } : {}),
  };
}

/** A thread's limit state from its saved history: what it has spent, and
 *  how far the user last let it go past its spend limit. `saved`: what was
 *  recorded when it last ran, which still counts turns a rewind or /clear
 *  has since cut from the history. */
export function limitsFromHistory(history: readonly AgentEvent[], saved?: SavedThreadLimits): SessionLimits {
  let threadSpendUsd = 0;
  const threadTokens: TokenCounts = { input: 0, output: 0 };
  let threadAllowanceUsd: number | null = null;
  let threadAllowedAt: number | undefined;
  for (const e of history) {
    threadSpendUsd += turnSpend(e);
    const tokens = turnTokens(e);
    threadTokens.input += tokens.input;
    threadTokens.output += tokens.output;
    if (e.type === 'limit_resolved' && e.limit === 'threadSpend' && e.decision === 'continue' && e.allowance !== undefined) {
      threadAllowanceUsd = e.allowance;
      threadAllowedAt = e.setting;
    }
  }
  threadSpendUsd = Math.max(threadSpendUsd, saved?.spendUsd ?? 0);
  threadTokens.input = Math.max(threadTokens.input, saved?.tokens?.input ?? 0);
  threadTokens.output = Math.max(threadTokens.output, saved?.tokens?.output ?? 0);
  if (saved?.allowanceUsd !== undefined && saved.allowanceUsd >= (threadAllowanceUsd ?? 0)) {
    threadAllowanceUsd = saved.allowanceUsd;
    threadAllowedAt = saved.allowedAt;
  }
  return { turn: null, threadSpendUsd, threadTokens, threadAllowanceUsd, ...(threadAllowedAt !== undefined ? { threadAllowedAt } : {}), pending: null, stopped: false, agentsRunning: false, agentsToReport: false };
}

// ─── Daily spend ───

/** Today's spend across threads and the daily allowance, if continued past. */
export function todaySpend(now = Date.now()): { usd: number; allowanceUsd: number | null; allowedAt?: number } {
  const saved = loadDailySpend();
  if (!saved || saved.day !== localDay(now)) return { usd: 0, allowanceUsd: null };
  return { usd: saved.usd, allowanceUsd: saved.allowanceUsd ?? null, ...(saved.allowedAt !== undefined ? { allowedAt: saved.allowedAt } : {}) };
}

function saveToday(usd: number, allowanceUsd: number | null, allowedAt: number | undefined, now: number): void {
  saveDailySpend({ day: localDay(now), usd, ...(allowanceUsd !== null ? { allowanceUsd } : {}), ...(allowedAt !== undefined ? { allowedAt } : {}) });
}

// ─── Turns ───

function newTurn(now: number): TurnLimits {
  return { startedAt: now, ended: false, toolIds: new Set(), waitMs: 0, waiting: 0, waitingSince: 0, toolAllowance: null, msAllowance: null };
}

/** Stop the turn's clock. Each pause needs its own resumeClock. */
function pauseClock(turn: TurnLimits, now: number): void {
  if (turn.waiting++ === 0) turn.waitingSince = now;
}

function resumeClock(turn: TurnLimits, now: number): void {
  if (--turn.waiting === 0) turn.waitMs += now - turn.waitingSince;
}

/** A prompt is going to the agent: start measuring a turn if none is
 *  running, and lift a stop from the turn before. Background agents still
 *  working from that one count toward the new turn from here: the user is
 *  there, and wants the thread to go on. Not while a limit question about
 *  them waits for its answer. */
export function promptSent(limits: SessionLimits, now = Date.now()): void {
  limits.stopped = false;
  if (limits.turn?.ended && !limits.pending) limits.turn = null;
  turnActive(limits, now);
}

/** The agent is replying: a turn it started itself is measured too. One that
 *  reports on background agents carries on with the turn that started them. */
export function turnActive(limits: SessionLimits, now = Date.now()): void {
  const turn = limits.turn ??= newTurn(now);
  if (!turn.ended) return;
  turn.ended = false;
  if (!limits.agentsRunning) resumeClock(turn, now);
}

/** Whether the thread has background agents at work, each time its tasks
 *  change. Their time counts toward the turn that started them, once it has
 *  ended too; time with nothing at work doesn't. */
export function backgroundAgents(limits: SessionLimits, running: boolean, now = Date.now()): void {
  if (running) limits.agentsToReport = true;
  if (running === limits.agentsRunning) return;
  limits.agentsRunning = running;
  if (!limits.turn?.ended) return;
  if (running) resumeClock(limits.turn, now);
  else pauseClock(limits.turn, now);
}

/** A tool call the agent or a subagent made, counted toward this turn's tool
 *  calls (see TurnLimits for a background subagent's). */
export function toolCallSeen(limits: SessionLimits, toolUseId: string): void {
  limits.turn?.toolIds.add(toolUseId);
}

/** Add what `result` cost to the thread's and today's spend, and its tokens
 *  to the thread's, for a turn cut short: ending the agent settles the rest. */
export function addSpend(limits: SessionLimits, result: AgentEvent, now = Date.now()): void {
  const tokens = turnTokens(result);
  limits.threadTokens.input += tokens.input;
  limits.threadTokens.output += tokens.output;
  const usd = turnSpend(result);
  if (usd > 0) {
    limits.threadSpendUsd += usd;
    const today = todaySpend(now);
    saveToday(today.usd + usd, today.allowanceUsd, today.allowedAt, now);
  }
}

/** The turn ended (its result arrived): add what it cost, and stop measuring
 *  it, unless background agents work on (see TurnLimits). */
export function turnEnded(limits: SessionLimits, result: AgentEvent, now = Date.now()): void {
  addSpend(limits, result, now);
  if (!limits.agentsToReport) limits.stopped = false;
  turnOver(limits, now);
}

/** The turn was stopped: whatever it does next isn't measured, unless its
 *  background agents work on, as Stop leaves them to. */
export function turnStopped(limits: SessionLimits, now = Date.now()): void {
  turnOver(limits, now);
}

function turnOver(limits: SessionLimits, now: number): void {
  const { turn, agentsRunning, agentsToReport } = limits;
  if (!agentsToReport) limits.turn = null;
  else if (turn && !turn.ended) {
    turn.ended = true;
    if (!agentsRunning) pauseClock(turn, now);
  }
  limits.agentsToReport = agentsRunning;
}

/** How long the turn has run, without time that doesn't count (waitMs). */
export function turnElapsedMs(turn: TurnLimits, now = Date.now()): number {
  const waitingNow = turn.waiting > 0 ? now - turn.waitingSince : 0;
  return Math.max(0, now - turn.startedAt - turn.waitMs - waitingNow);
}

/** Don't count the time `wait` takes toward the turn's minutes: the thread
 *  is waiting on the user (a permission prompt, a question, a limit). */
export function whileWaiting<T>(limits: SessionLimits, wait: Promise<T>, now: () => number = Date.now): Promise<T> {
  const turn = limits.turn;
  if (!turn) return wait;
  pauseClock(turn, now());
  return wait.finally(() => resumeClock(turn, now()));
}

/** Don't count the time the PC sleeps toward the turn's minutes, from now
 *  until the returned function is called. */
export function whileAsleep(limits: SessionLimits, now = Date.now()): (now?: number) => void {
  const turn = limits.turn;
  if (!turn) return () => {};
  pauseClock(turn, now);
  return (woke = Date.now()) => resumeClock(turn, woke);
}

export function limitUsage(limits: SessionLimits, now = Date.now()): LimitUsage {
  const today = todaySpend(now);
  const turn = limits.turn;
  return {
    dailySpendUsd: today.usd,
    dailyAllowanceUsd: today.allowanceUsd,
    dailyAllowedAt: today.allowedAt,
    threadSpendUsd: limits.threadSpendUsd,
    threadAllowanceUsd: limits.threadAllowanceUsd,
    threadAllowedAt: limits.threadAllowedAt,
    turnToolCalls: turn?.toolIds.size ?? 0,
    turnToolAllowance: turn?.toolAllowance ?? null,
    turnToolsAllowedAt: turn?.toolsAllowedAt,
    turnMs: turn ? turnElapsedMs(turn, now) : 0,
    turnMsAllowance: turn?.msAllowance ?? null,
    turnMinutesAllowedAt: turn?.minutesAllowedAt,
  };
}

// ─── The gate ───

export interface LimitGateContext {
  limits: SessionLimits;
  /** Read again when a question is answered: a limit may be changed while
   *  the thread waits. */
  readonly settings: GroveBenchSettings;
  emit: Emit;
  /** Stop the turn, once the user chose to (or didn't answer in time). */
  stopTurn: () => void;
  now?: () => number;
}

/**
 * Called before a tool call runs. Resolves 'continue' at once while no limit
 * is reached; otherwise asks in the thread and waits. Parallel calls share
 * the one question. 'stop' means refuse the call: the turn is being stopped,
 * or `signal` aborted, as the agent no longer waits for this call. The
 * question goes once it waits for none of them.
 */
export function beforeToolUse(ctx: LimitGateContext, toolUseId: string, signal?: AbortSignal): Promise<LimitDecision> {
  const { limits } = ctx;
  if (limits.stopped || signal?.aborted) return Promise.resolve('stop');
  toolCallSeen(limits, toolUseId);
  if (limits.pending) return hold(limits.pending, signal);
  const now = ctx.now ?? Date.now;
  const reached = reachedLimit(ctx.settings, limitUsage(limits, now()));
  if (!reached) return Promise.resolve('continue');
  return hold(askToContinue(ctx, reached), signal);
}

/** Hold a tool call until `pending` is answered or `signal` aborts. */
function hold(pending: PendingLimit, signal?: AbortSignal): Promise<LimitDecision> {
  pending.calls++;
  if (!signal) return pending.answer;
  return new Promise((done) => {
    const onAbort = () => {
      if (--pending.calls === 0) pending.resolve('stop', 'withdrawn');
      done('stop');
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void pending.answer.then((decision) => {
      signal.removeEventListener('abort', onAbort);
      done(decision);
    });
  });
}

function askToContinue(ctx: LimitGateContext, reached: ReachedLimit): PendingLimit {
  const { limits, emit } = ctx;
  const now = ctx.now ?? Date.now;
  const requestId = `limit_${randomUUID()}`;
  const askedAt = now();
  let resolve!: PendingLimit['resolve'];
  const answer = new Promise<LimitDecision>((done) => {
    const timer = setTimeout(() => resolve('stop', 'timeout'), LIMIT_TIMEOUT_MS);
    resolve = (decision, ending) => {
      if (limits.pending?.requestId !== requestId) return;
      clearTimeout(timer);
      limits.pending = null;
      const allowance = decision === 'continue' ? allow(ctx, reached, askedAt, now()) : undefined;
      // Only the calls it held are gone: the thread goes on, and the next
      // call asks again.
      if (decision === 'stop' && ending !== 'withdrawn') limits.stopped = true;
      emit({
        type: 'limit_resolved',
        requestId,
        limit: reached.limit,
        decision,
        ...allowance,
        ...(ending === 'timeout' || ending === 'withdrawn' ? { reason: ending } : {}),
      });
      done(decision);
      if (decision === 'stop' && (ending === 'answered' || ending === 'timeout')) ctx.stopTurn();
    };
  });
  const pending: PendingLimit = { requestId, reached, calls: 0, answer, resolve };
  limits.pending = pending;
  emit({
    type: 'limit_request',
    requestId,
    limit: reached.limit,
    used: reached.used,
    reachedAt: reached.reachedAt,
    nextAllowance: reached.nextAllowance,
    at: askedAt,
  });
  void whileWaiting(limits, answer, now);
  return pending;
}

/** Let the thread go on for another round of the limit as it is set now, from
 *  where its spend stands now: other threads add to today's while it waits.
 *  Returns the new allowance, in the limit's units, and that setting, for the
 *  log; undefined when nothing is in the way any more. */
function allow(ctx: LimitGateContext, reached: ReachedLimit, askedAt: number, now: number): { allowance: number; setting: number } | undefined {
  const { limits } = ctx;
  const setting = limitSetting(ctx.settings, reached.limit);
  // Turned off meanwhile.
  if (setting <= 0) return undefined;
  let allowance = reached.used + setting;
  switch (reached.limit) {
    case 'dailySpend': {
      const today = todaySpend(now);
      // Past midnight the spend starts again, and so does the limit.
      if (localDay(now) !== localDay(askedAt) && today.usd < standsAt(setting, today.allowanceUsd, today.allowedAt)) return undefined;
      allowance = today.usd + setting;
      saveToday(today.usd, allowance, setting, now);
      break;
    }
    case 'threadSpend':
      allowance = limits.threadSpendUsd + setting;
      limits.threadAllowanceUsd = allowance;
      limits.threadAllowedAt = setting;
      break;
    case 'turnToolCalls':
      if (limits.turn) Object.assign(limits.turn, { toolAllowance: allowance, toolsAllowedAt: setting });
      break;
    case 'turnMinutes':
      if (limits.turn) Object.assign(limits.turn, { msAllowance: allowance * MINUTE_MS, minutesAllowedAt: setting });
      break;
  }
  return { allowance, setting };
}

/** Answer the limit question waiting in the thread. False when there is
 *  none with this id (already answered, stopped or timed out). */
export function respondToLimit(limits: SessionLimits, requestId: string, decision: LimitDecision): boolean {
  const pending = limits.pending;
  if (!pending || pending.requestId !== requestId) return false;
  pending.resolve(decision, 'answered');
  return true;
}

/** The turn is stopping some other way (Stop, sleep, close): settle a limit
 *  question still waiting, without stopping the turn a second time. */
export function cancelLimit(limits: SessionLimits): void {
  limits.pending?.resolve('stop', 'cancelled');
}
