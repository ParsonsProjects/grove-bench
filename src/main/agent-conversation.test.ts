import { describe, it, expect } from 'vitest';
import type { AgentEvent } from '../shared/types.js';
import { ownEvents, sessionToReturnTo, withoutCutSessions } from './agent-conversation.js';
import { findRewindForkPoint } from './agent-utils.js';
import { lastRunningCost } from './adapters/running-cost.js';
import { lastScheduledPrompts } from './adapters/claude-schedules.js';

const user = (uuid: string): AgentEvent => ({ type: 'user_message', text: uuid, uuid });
const reply = (uuid: string): AgentEvent => ({ type: 'assistant_text', text: uuid, uuid });
const cost = (sessionCostUsd: number): AgentEvent => ({ type: 'result', subtype: 'success', isError: false, totalCostUsd: 0.1, sessionCostUsd });
const fresh: AgentEvent = { type: 'status', message: 'afresh', newConversation: true };
const to = (from: string, next: string, more: { fromSession?: string; fromModel?: string; returned?: true } = {}): AgentEvent =>
  ({ type: 'agent_changed', from, to: next, fromName: from, toName: next, transcript: true, ...more });

/** On x, to y, and back to x. */
const there = [user('x1'), reply('rx1'), cost(1), to('x', 'y', { fromSession: 'sx', fromModel: 'mx' }), fresh, user('y1'), reply('ry1'), cost(5)];
const andBack = [...there, to('y', 'x', { fromSession: 'sy', returned: true }), user('x2'), reply('rx2')];

const uuids = (events: Iterable<AgentEvent>) => [...events].flatMap((e) => ('uuid' in e && e.uuid ? [e.uuid] : []));

describe("an agent's own conversation", () => {
  it('ends at a switch to an agent that started afresh, or a new conversation', () => {
    expect(uuids(ownEvents(there))).toEqual(['ry1', 'y1']);
    expect(uuids(ownEvents([user('a'), fresh, user('b')]))).toEqual(['b']);
  });

  it("skips the other agents' turns for one that came back", () => {
    expect(uuids(ownEvents(andBack))).toEqual(['rx2', 'x2', 'rx1', 'x1']);
    // Its session was gone after all.
    expect(uuids(ownEvents([...andBack, fresh, user('x3')]))).toEqual(['x3']);
  });

  it("keeps the running cost and scheduled prompts it left with, not the other agent's", () => {
    expect(lastRunningCost(andBack)).toBe(1);
    expect(lastRunningCost(there)).toBe(5);
    const prompts = [{ id: 'c1' }] as never;
    const scheduled: AgentEvent[] = [{ type: 'scheduled_prompts', prompts }, ...andBack];
    expect(lastScheduledPrompts(scheduled)).toBe(prompts);
    expect(lastScheduledPrompts(scheduled.slice(0, 6))).toEqual([]);
  });
});

describe('a rewind across switches', () => {
  it("forks only at the agent's own turns", () => {
    // The first message after coming back: where it had left off.
    expect(findRewindForkPoint(andBack, 'x2')).toBe('rx1');
    // The other agent's message isn't in this one's session.
    expect(findRewindForkPoint(andBack, 'y1')).toBeNull();
    expect(findRewindForkPoint(andBack, 'x1')).toBeNull();
    expect(findRewindForkPoint([...andBack, user('x3')], 'x3')).toBe('rx2');
  });

  const kept = (history: AgentEvent[], at: string) => {
    const i = history.findIndex((e) => e.type === 'user_message' && e.uuid === at);
    return withoutCutSessions(history.slice(0, i), history.slice(i));
  };

  it('leaves no way back to a session that holds the turns it took out', () => {
    // Back on y after x2: y's rewind to y1 takes x2 out, which x's session has.
    const history = [...andBack, to('x', 'y', { fromSession: 'sx', returned: true }), user('y2')];
    expect(sessionToReturnTo(history, 'x')).toEqual({ sessionId: 'sx', model: undefined });
    expect(sessionToReturnTo(kept(history, 'y1'), 'x')).toBeNull();
  });

  it("nor to the agent's own at that point, but keeps the others", () => {
    const history = [...andBack, to('x', 'z', { fromSession: 'sx' }), fresh, user('z1')];
    const after = kept(history, 'x2');
    // x's turns were cut; y had none after its session was left.
    expect(sessionToReturnTo(after, 'x')).toBeNull();
    expect(sessionToReturnTo(after, 'y')).toEqual({ sessionId: 'sy', model: undefined });
  });
});

describe('a rewind that cuts one agent and keeps another', () => {
  it("still knows the other agent's earlier turns", () => {
    // x, y, x again, y again, z; rewound to y's last message.
    const history = [
      ...andBack, to('x', 'y', { fromSession: 'sx', returned: true }), user('y2'), reply('ry2'),
      to('y', 'z', { fromSession: 'sy' }), fresh, user('z1'),
    ];
    const i = history.findIndex((e) => e.type === 'user_message' && e.uuid === 'y2');
    const after = withoutCutSessions(history.slice(0, i), history.slice(i));
    expect(sessionToReturnTo(after, 'y')).toBeNull();
    expect(sessionToReturnTo(after, 'x')?.sessionId).toBe('sx');
    const back = [...after, to('z', 'x', { returned: true }), user('x3')];
    expect(uuids(ownEvents(back))).toEqual(['x3', 'rx2', 'x2', 'rx1', 'x1']);
    expect(findRewindForkPoint(back, 'x2')).toBe('rx1');
  });
});

describe('sessionToReturnTo', () => {
  it('is the session and model the agent had when the thread last left it', () => {
    expect(sessionToReturnTo(there, 'x')).toEqual({ sessionId: 'sx', model: 'mx' });
    expect(sessionToReturnTo(there, 'y')).toBeNull();
    expect(sessionToReturnTo([...there, to('x', 'y')], 'x')).toBeNull();
  });
});
