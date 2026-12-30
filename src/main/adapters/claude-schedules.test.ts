import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent } from '../../shared/types.js';
import { DUE_GRACE_MS, ScheduleTracker, hasPendingPrompt, lastScheduledPrompts, resumedPrompts } from './claude-schedules.js';

/** What the CLI's tools return (CLI 2.1's own values). */
const NIGHTLY = { id: 'daa8da78', humanSchedule: 'Every day at 3:07 AM', recurring: true, durable: false, nextFireAt: 5_000, maxAgeMs: 10_000 };
const ONCE = { id: 'a7fdf738', humanSchedule: '2 16 30 12 *', recurring: false, durable: false, nextFireAt: 5_000 };
const SAVED = { ...NIGHTLY, id: 'eb3c7f8e', durable: true };

const names = new Map([['t-create', 'CronCreate'], ['t-delete', 'CronDelete'], ['t-wake', 'ScheduleWakeup'], ['t-other', 'Bash']]);

/** A tracker, and the ids it holds after each tool result. */
function tracking(...args: ConstructorParameters<typeof ScheduleTracker>) {
  const tracker = new ScheduleTracker(...args);
  let prompts = args[0] ?? [];
  const read = () => {
    prompts = tracker.takeChange() ?? prompts;
    return prompts;
  };
  const result = (id: string, output: unknown) => {
    tracker.observe({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '' }] }, tool_use_result: output } as never, names, 1_000);
    return read();
  };
  return { tracker, read, result };
}
const ids = (prompts: readonly { id: string }[]) => prompts.map((p) => p.id);

describe('ScheduleTracker', () => {
  it('reads what the tools return', () => {
    const { result } = tracking();
    result('t-create', NIGHTLY);
    result('t-create', ONCE);
    result('t-create', SAVED);
    expect(result('t-wake', { scheduledFor: 6_000, clampedDelaySeconds: 60, wasClamped: false })).toEqual([
      { id: 'daa8da78', recurring: true, expiresAt: 11_000 },
      { id: 'a7fdf738', dueAt: 5_000 },
      { id: 'eb3c7f8e', recurring: true, expiresAt: 11_000, saved: true },
      { id: 'wakeup', dueAt: 6_000, untilExit: true },
    ]);
  });

  it('drops the ones deleted, and a wakeup that is cancelled or replaced', () => {
    const { result } = tracking();
    result('t-create', NIGHTLY);
    result('t-wake', { scheduledFor: 6_000 });
    expect(result('t-wake', { scheduledFor: 7_000 })).toContainEqual({ id: 'wakeup', dueAt: 7_000, untilExit: true });
    expect(ids(result('t-wake', { scheduledFor: 0, stopped: true, cancelledWakeups: 1 }))).toEqual(['daa8da78']);
    result('t-wake', { scheduledFor: 8_000 });
    expect(ids(result('t-delete', { id: 'ec89e3ec', endedLoopWakeup: true }))).toEqual(['daa8da78']);
    expect(result('t-delete', { id: 'daa8da78' })).toEqual([]);
  });

  it('reads nothing into a call that failed, or another tool', () => {
    const { result } = tracking();
    expect(result('t-create', 'Error: invalid cron expression')).toEqual([]);
    expect(result('t-other', NIGHTLY)).toEqual([]);
  });

  it("goes by Claude Code's own list as a turn ends, which leaves the saved ones out", () => {
    const { tracker, read, result } = tracking([{ id: 'restored', recurring: true }]);
    result('t-create', NIGHTLY);
    result('t-create', ONCE);
    result('t-create', SAVED);
    result('t-wake', { scheduledFor: 6_000 });
    // The wakeup is listed under an id of its own.
    tracker.turnEnding([{ id: 'daa8da78', recurring: true }, { id: 'ec89e3ec', recurring: false }, { id: 'unseen', recurring: true }]);
    expect(ids(read())).toEqual(['daa8da78', 'eb3c7f8e', 'wakeup', 'unseen']);
    tracker.turnEnding([]);
    expect(ids(read())).toEqual(['eb3c7f8e']);
  });

  it('leaves the list alone when a turn ends without one', () => {
    const { tracker, read, result } = tracking();
    result('t-create', NIGHTLY);
    tracker.turnEnding(undefined);
    expect(ids(read())).toEqual(['daa8da78']);
  });

  it('says so only when the list changed', () => {
    const tracker = new ScheduleTracker([{ id: 'c1', recurring: true }]);
    tracker.turnEnding([{ id: 'c1', recurring: true }]);
    expect(tracker.takeChange()).toBeNull();
    tracker.turnEnding([]);
    expect(tracker.takeChange()).toEqual([]);
    expect(tracker.takeChange()).toBeNull();
  });

  it('marks those from before a /clear as ending with the process, but not the saved ones', () => {
    const { tracker, read, result } = tracking();
    result('t-create', NIGHTLY);
    result('t-create', SAVED);
    tracker.observe({ type: 'conversation_reset' } as never, names);
    expect(read().map((p) => p.untilExit)).toEqual([true, undefined]);
  });
});

describe('hasPendingPrompt', () => {
  it('counts a one-time prompt until just past its time, and a repeating one until it expires', () => {
    expect(hasPendingPrompt(undefined)).toBe(false);
    expect(hasPendingPrompt([])).toBe(false);
    expect(hasPendingPrompt([{ id: 'a', dueAt: 1_000 }], 1_000 + DUE_GRACE_MS - 1)).toBe(true);
    expect(hasPendingPrompt([{ id: 'a', dueAt: 1_000 }], 1_000 + DUE_GRACE_MS)).toBe(false);
    expect(hasPendingPrompt([{ id: 'b', recurring: true }])).toBe(true);
    expect(hasPendingPrompt([{ id: 'b', recurring: true, expiresAt: 2_000 }], 1_999)).toBe(true);
    expect(hasPendingPrompt([{ id: 'b', recurring: true, expiresAt: 2_000 }], 2_000)).toBe(false);
  });
});

describe('what comes back when a conversation is resumed', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-schedules-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('reads the last list in the history', () => {
    expect(lastScheduledPrompts([])).toEqual([]);
    expect(lastScheduledPrompts([
      { type: 'scheduled_prompts', prompts: [{ id: 'a', recurring: true }] },
      { type: 'scheduled_prompts', prompts: [{ id: 'b', recurring: true }] },
      { type: 'process_exit' },
    ])).toEqual([{ id: 'b', recurring: true }]);
  });

  it.each([
    { type: 'agent_changed', from: 'claude-code', to: 'gemini', fromName: 'Claude Code', toName: 'Gemini CLI', transcript: true },
    { type: 'status', message: 'Started a new conversation.', newConversation: true },
  ] as AgentEvent[])('leaves out those from before $type', (event) => {
    expect(lastScheduledPrompts([{ type: 'scheduled_prompts', prompts: [{ id: 'a', recurring: true }] }, event])).toEqual([]);
  });

  it('leaves out wakeups, one-time prompts missed meanwhile, and expired ones', async () => {
    const kept = [{ id: 'a', recurring: true as const, expiresAt: 2_000 }, { id: 'b', dueAt: 2_000 }];
    expect(await resumedPrompts([
      ...kept,
      { id: 'late', dueAt: 900 },
      { id: 'expired', recurring: true, expiresAt: 900 },
      { id: 'wakeup', dueAt: 2_000, untilExit: true },
    ], dir, true, 1_000)).toEqual(kept);
  });

  it("keeps a saved one while it is in the project's file, and its settings are used", async () => {
    const saved = [{ id: 'here', recurring: true as const, saved: true as const }, { id: 'gone', recurring: true as const, saved: true as const }];
    expect(await resumedPrompts(saved, dir, true)).toEqual([]);
    fs.mkdirSync(path.join(dir, '.claude'));
    fs.writeFileSync(path.join(dir, '.claude', 'scheduled_tasks.json'), JSON.stringify({ tasks: [{ id: 'here', cron: '9 4 * * *' }] }));
    expect(await resumedPrompts(saved, dir, true)).toEqual([saved[0]]);
    expect(await resumedPrompts(saved, dir, false)).toEqual([]);
    fs.writeFileSync(path.join(dir, '.claude', 'scheduled_tasks.json'), 'x');
    expect(await resumedPrompts(saved, dir, true)).toEqual([]);
  });
});
