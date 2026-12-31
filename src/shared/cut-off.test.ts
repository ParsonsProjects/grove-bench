import { describe, it, expect } from 'vitest';
import { CONTINUE_PROMPT, cutOffDivider, cutOffReasonText, openCutOff } from './cut-off.js';
import type { AgentEvent } from './types.js';

const prompt = (text = 'Run the tests'): AgentEvent => ({ type: 'user_message', text });
const cut: AgentEvent = { type: 'turn_cut_off', reason: 'update', at: 1_000 };
const exit: AgentEvent = { type: 'process_exit' };
const result: AgentEvent = { type: 'result', subtype: 'success', isError: false };

describe('openCutOff', () => {
  it('finds a cut-off turn nothing has answered, past the exit written after it', () => {
    expect(openCutOff([prompt(), cut, exit])).toEqual({ reason: 'update', at: 1_000 });
    expect(openCutOff([prompt(), cut])).toEqual({ reason: 'update', at: 1_000 });
  });

  it('is answered by a prompt, a dismissal, or a later turn that ended', () => {
    expect(openCutOff([prompt(), cut, exit, prompt(CONTINUE_PROMPT)])).toBeNull();
    expect(openCutOff([prompt(), cut, exit, { type: 'turn_cut_off_dismissed' }])).toBeNull();
    expect(openCutOff([prompt(), cut, exit, prompt(), result])).toBeNull();
  });

  it("counts a turn left unfinished past the result of the stopped one before it", () => {
    const overtaken: AgentEvent = { type: 'result', subtype: 'success', isError: false, overtaken: true };
    expect(openCutOff([prompt(), prompt(), overtaken], true)).toEqual({ reason: 'unknown', inferred: true });
    expect(openCutOff([prompt(), prompt(), overtaken, result], true)).toBeNull();
  });

  it("isn't answered by a steer, or by a subagent's events", () => {
    expect(openCutOff([prompt(), cut, exit, { type: 'user_message', text: 'and this', steer: true }])).toEqual({ reason: 'update', at: 1_000 });
    expect(openCutOff([prompt(), cut, { type: 'result', subtype: 'success', isError: false, parentToolUseId: 't1' } as AgentEvent])).toEqual({ reason: 'update', at: 1_000 });
  });

  it("isn't answered by an agent that started again and stopped, as the thread isn't either", () => {
    const again = [prompt(), cut, exit, { type: 'mode_sync', mode: 'default', source: 'session' } as AgentEvent, exit];
    expect(openCutOff(again)).toEqual({ reason: 'update', at: 1_000 });
    expect(openCutOff([prompt(), cut, exit, result])).toEqual({ reason: 'update', at: 1_000 });
  });

  it('an exit of its own (a thread closed, an agent that died) ends the turn: nothing cut off', () => {
    expect(openCutOff([prompt(), exit])).toBeNull();
    expect(openCutOff([prompt(), exit], true)).toBeNull();
  });

  it('counts a turn left unfinished (a crash) only with no agent running', () => {
    const crashed = [prompt(), { type: 'assistant_text', text: 'Running them' } as AgentEvent];
    expect(openCutOff(crashed)).toBeNull();
    expect(openCutOff(crashed, true)).toEqual({ reason: 'unknown', inferred: true });
    expect(openCutOff([prompt(), result], true)).toBeNull();
    expect(openCutOff([], true)).toBeNull();
  });

  describe('with no agent running, after a turn that ended', () => {
    const done: AgentEvent[] = [prompt(), { ...result, at: 1_000 }];
    const say = (over: object = {}) => ({ type: 'assistant_text', text: 'It found two', uuid: 'u1', ...over }) as AgentEvent;
    const agents = (ids: string[], over: object = { at: 2_000 }, taskType = 'local_agent') =>
      ({ type: 'background_tasks_changed', tasks: ids.map((taskId) => ({ taskId, taskType, description: '' })), ...over }) as AgentEvent;

    it('counts a turn the agent started itself', () => {
      expect(openCutOff([...done, say()])).toBeNull();
      expect(openCutOff([...done, say()], true)).toEqual({ reason: 'unknown', inferred: true });
      expect(openCutOff([...done, { type: 'assistant_tool_use', toolName: 'Bash', toolUseId: 't1', toolInput: {}, uuid: 'u2' }, { type: 'tool_result', toolUseId: 't1', content: 'ok', isError: false }], true)).toEqual({ reason: 'unknown', inferred: true });
      expect(openCutOff([...done, say(), result], true)).toBeNull();
      expect(openCutOff([...done, say(), exit], true)).toBeNull();
      // One already marked keeps its reason.
      expect(openCutOff([...done, say(), cut, exit], true)).toEqual({ reason: 'update', at: 1_000 });
    });

    it("doesn't take a background subagent's own events for one", () => {
      expect(openCutOff([...done, say({ parentToolUseId: 't1' })], true)).toBeNull();
    });

    it('counts background agents that were still at work', () => {
      const [asked, ended] = done;
      expect(openCutOff([asked, agents(['a1']), ended, say({ parentToolUseId: 't1' })], true)).toEqual({ reason: 'unknown', inferred: true });
      expect(openCutOff([asked, agents(['a1']), ended, agents([])], true)).toBeNull();
      expect(openCutOff([asked, agents(['a1']), ended, exit], true)).toBeNull();
      expect(openCutOff([asked, agents(['b1'], { at: 2_000 }, 'local_bash'), ended], true)).toBeNull();
    });

    it('says nothing of histories from before those were dated', () => {
      expect(openCutOff([prompt(), result, say()], true)).toBeNull();
      expect(openCutOff([prompt(), agents(['a1'], {}), result], true)).toBeNull();
    });
  });
});

describe('text', () => {
  it('says why, with the time when known', () => {
    expect(cutOffReasonText('update')).toBe('Grove Bench closed to install an update, while the agent was still working.');
    expect(cutOffReasonText('quit')).toBe('Grove Bench was closed while the agent was still working.');
    expect(cutOffReasonText('windows')).toBe('Windows shut down or signed out while the agent was still working.');
    expect(cutOffReasonText('unknown')).toBe('Grove Bench stopped before the agent finished.');
    const today = new Date();
    today.setHours(14, 5, 0, 0);
    expect(cutOffReasonText('quit', today.getTime())).toMatch(/^Grove Bench was closed at \d{1,2}:05/);
    // Days ago: the day too.
    expect(cutOffReasonText('quit', new Date(2026, 0, 1, 14, 5).getTime())).toMatch(/^Grove Bench was closed on .+ at \d{1,2}:05/);
    expect(cutOffReasonText('update', undefined, true)).toBe('Grove Bench closed to install an update, while the agents were still working.');
    expect(cutOffReasonText('unknown', undefined, true)).toBe('Grove Bench stopped before the agents finished.');
    expect(cutOffDivider('update')).toBe('Cut off when Grove Bench closed to install an update');
    expect(cutOffDivider('unknown')).toBe('Cut off when Grove Bench stopped');
  });
});
