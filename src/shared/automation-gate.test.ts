import { describe, it, expect } from 'vitest';
import { checkGate, STALE_USAGE_MS, type GateInput, type GateSettings } from './automation-gate.js';
import type { ProviderUsage } from './types.js';

const NOW = 1_800_000_000_000;
const settings: GateSettings = { paused: false, fiveHourPercent: 60, weeklyPercent: 70, maxThreads: 2 };
const hourOn = NOW / 1000 + 3600;

function usage(windows: Record<string, number>, fetchedAt = NOW, resetsAt = hourOn): ProviderUsage {
  return {
    available: true,
    fetchedAt,
    windows: Object.entries(windows).map(([id, u]) => ({ id, label: id === 'five_hour' ? '5-hour' : 'Weekly', utilization: u, resetsAt })),
  };
}

function gate(over: Partial<Omit<GateInput, 'account'>> & { account?: Partial<GateInput['account']> } = {}) {
  return checkGate({
    work: 'thread',
    settings,
    running: 0,
    now: NOW,
    ...over,
    account: { reportsPlan: true, usage: usage({ five_hour: 0.1, seven_day: 0.1 }), running: 0, ...over.account },
  });
}

describe('the gate', () => {
  it('is open with room on the plan and under the cap', () => {
    expect(gate()).toEqual({ open: true });
  });

  it('is closed while paused, for turns too', () => {
    expect(gate({ settings: { ...settings, paused: true } })).toEqual({ open: false, reason: 'paused' });
    expect(gate({ work: 'turn', settings: { ...settings, paused: true } })).toEqual({ open: false, reason: 'paused' });
  });

  it('holds new threads at the cap, not turns in open ones, and has no cap at 0', () => {
    expect(gate({ running: 2 })).toEqual({ open: false, reason: 'cap', running: 2, max: 2 });
    expect(gate({ work: 'turn', running: 2 })).toEqual({ open: true });
    expect(gate({ running: 9, settings: { ...settings, maxThreads: 0 } })).toEqual({ open: true });
  });

  it('closes at a window\'s limit, saying when it resets', () => {
    expect(gate({ account: { usage: usage({ five_hour: 0.6 }) } })).toEqual({
      open: false, reason: 'plan', window: '5-hour', percent: 60, limit: 60, until: hourOn,
    });
    expect(gate({ account: { usage: usage({ seven_day: 0.7 }) } })).toMatchObject({ reason: 'plan', window: 'Weekly', limit: 70 });
    expect(gate({ account: { usage: usage({ seven_day_opus: 0.95 }) } })).toMatchObject({ reason: 'plan', limit: 70 });
    // Claude's per-model weekly windows (mapClaudeUsage names them model:<name>).
    expect(gate({ account: { usage: usage({ 'model:Fable': 0.95 }) } })).toMatchObject({ reason: 'plan', percent: 95, limit: 70 });
    expect(gate({ account: { usage: usage({ 'model:Fable': 0.5 }) } })).toEqual({ open: true });
    expect(gate({ work: 'turn', account: { usage: usage({ five_hour: 0.9 }) } })).toMatchObject({ reason: 'plan' });
  });

  it('names the window that resets last when several are over', () => {
    const u = usage({ five_hour: 0.9 });
    u.windows.push({ id: 'seven_day', label: 'Weekly', utilization: 0.8, resetsAt: hourOn + 86_400 });
    expect(gate({ account: { usage: u } })).toMatchObject({ window: 'Weekly', until: hourOn + 86_400 });
  });

  it('ignores windows with no limit set, extra usage, and windows that have reset', () => {
    expect(gate({ settings: { ...settings, fiveHourPercent: 0 }, account: { usage: usage({ five_hour: 1 }) } })).toEqual({ open: true });
    expect(gate({ account: { usage: usage({ extra_usage: 1 }) } })).toEqual({ open: true });
    expect(gate({ account: { usage: usage({ five_hour: 1 }, NOW, NOW / 1000 - 1) } })).toEqual({ open: true });
  });

  it('lets agents with no plan through: an API key, or no plan figures at all', () => {
    expect(gate({ account: { usage: { available: false, windows: [], fetchedAt: NOW } } })).toEqual({ open: true });
    expect(gate({ account: { reportsPlan: false, usage: null, running: 5 } })).toEqual({ open: true });
  });

  it('starts one thread on stale or unknown figures, then waits for fresh ones', () => {
    const stale = usage({ five_hour: 0.1 }, NOW - STALE_USAGE_MS - 1);
    expect(gate({ account: { usage: stale } })).toEqual({ open: true });
    expect(gate({ account: { usage: stale, running: 1 } })).toEqual({ open: false, reason: 'stale' });
    expect(gate({ account: { usage: null, running: 1 } })).toEqual({ open: false, reason: 'stale' });
    expect(gate({ work: 'turn', account: { usage: null, running: 1 } })).toEqual({ open: true });
    // A rate-limit event since the fetch counts as fresh.
    expect(gate({ account: { usage: { ...stale, updatedAt: NOW }, running: 1 } })).toEqual({ open: true });
  });

  it('still closes on stale figures over the limit', () => {
    expect(gate({ account: { usage: usage({ five_hour: 0.9 }, 0) } })).toMatchObject({ reason: 'plan' });
  });
});
