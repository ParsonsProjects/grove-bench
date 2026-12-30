import { describe, it, expect, beforeEach } from 'vitest';
import { messageStore, type SteerItem } from '../stores/messages.svelte.js';
import { queueSummary } from './queue-summary.svelte.js';

const SID = 'qs';
const steer = (phase: SteerItem['phase']): SteerItem => ({ id: phase, displayText: 'x', outgoing: 'x', phase, sendAt: 5000 });

describe('queueSummary', () => {
  beforeEach(() => messageStore.destroyAllSessions());

  it('is empty with nothing waiting', () => {
    expect(queueSummary(SID, 0)).toBe('');
  });

  it('says when a paused queue resumes by itself', () => {
    messageStore.queuedBySession = { [SID]: [{ id: 'q', displayText: 'y', outgoing: 'y' }] };
    messageStore.queuePausedBySession = { [SID]: true };
    expect(queueSummary(SID, 0)).toBe('1 queued, paused');
    messageStore.queueResumeAtBySession = { [SID]: Date.now() + 3_600_000 };
    expect(queueSummary(SID, 0)).toMatch(/^1 queued, resumes \d/);
  });

  it('counts down to a held steer, before the queue', () => {
    messageStore.steersBySession = { [SID]: [steer('sent'), steer('holding')] };
    messageStore.queuedBySession = { [SID]: [{ id: 'q', displayText: 'y', outgoing: 'y' }] };
    expect(queueSummary(SID, 1200)).toBe('steering in 4s · 1 queued');
    messageStore.steersBySession = { [SID]: [steer('sent')] };
    expect(queueSummary(SID, 1200)).toBe('1 steering · 1 queued');
  });
});
