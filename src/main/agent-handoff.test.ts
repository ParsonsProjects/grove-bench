import { describe, it, expect } from 'vitest';
import path from 'node:path';
import type { AgentEvent } from '../shared/types.js';
import { HANDOFF_DEFAULT_CHARS, HANDOFF_MAX_CHARS, THREAD_READ_CHARS, answering, canReadThread, clearedHistory, eventsAgentMaySee, eventsSinceAgentChange, handoffChars, handoffNote, instructionsDue, isSlashCommand, lastAgentChange, pendingHandoff, readThread } from './agent-handoff.js';
import { buildContentBlock } from '../shared/prompt-text.js';
import { goalInputFromEvents } from './session-goal.js';

const switched = (transcript: boolean, fromName = 'Claude Agent', toName = 'Gemini CLI'): Extract<AgentEvent, { type: 'agent_changed' }> =>
  ({ type: 'agent_changed', from: 'claude-code', to: 'gemini-cli', fromName, toName, transcript });

/** Half of a character that takes two. */
const HALF = /\p{Surrogate}/u;

describe('pendingHandoff', () => {
  it('is the last switch that asked for a transcript, until the new agent replies', () => {
    const events: AgentEvent[] = [{ type: 'user_message', text: 'hi' }, switched(true), { type: 'status', message: 'Switched' }];
    expect(pendingHandoff(events)?.index).toBe(1);
    // A message the agent never answered (its start failed) leaves it pending.
    const sent: AgentEvent[] = [...events, { type: 'user_message', text: 'next' }, { type: 'error', message: 'auth' }];
    expect(pendingHandoff(sent)?.index).toBe(1);
    expect(pendingHandoff([...sent, { type: 'assistant_text', text: 'On it', uuid: 'a1' }])).toBeNull();
    expect(pendingHandoff([{ type: 'user_message', text: 'hi' }, switched(false)])).toBeNull();
    expect(pendingHandoff([])).toBeNull();
  });

  it('is due until a turn took it, whatever the agent said, once the thread records that', () => {
    const result = (more = {}): AgentEvent => ({ type: 'result', subtype: 'success', isError: false, ...more });
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'hi' }, result({ tookTranscript: true }), { ...switched(true), tracked: true },
      { type: 'user_message', text: '/review' }, { type: 'assistant_text', text: 'Reviewed', uuid: 'a1' }, result(),
    ];
    expect(pendingHandoff(events)?.index).toBe(2);
    expect(pendingHandoff([...events, { type: 'user_message', text: 'next' }, result({ tookTranscript: true })])).toBeNull();
    expect(pendingHandoff([{ ...switched(false), tracked: true }])).toBeNull();
  });

  it('knows when the latest message is being answered', () => {
    const asked: AgentEvent = { type: 'user_message', text: 'x' };
    const said: AgentEvent = { type: 'assistant_text', text: 'y', uuid: 'a1' };
    const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };
    expect(answering([asked, said])).toBe(true);
    expect(answering([asked, said, { ...asked, steer: true }])).toBe(true);
    expect(answering([asked, said, ended])).toBe(false);
    expect(answering([asked, said, asked])).toBe(false);
    expect(answering([asked, { ...said, parentToolUseId: 't1' }])).toBe(false);
  });

  it("takes only the agent's own commands for one, or what looks like one until it has listed them", () => {
    expect(isSlashCommand('/review the change', ['review'])).toBe(true);
    expect(isSlashCommand('/review the change', ['compact'])).toBe(false);
    expect(isSlashCommand('/clear', ['compact'])).toBe(true);
    expect(isSlashCommand('/review the change')).toBe(true);
    expect(isSlashCommand('/src/app.ts fails')).toBe(false);
  });

  it('knows slash commands and the last switch', () => {
    expect(isSlashCommand('/clear')).toBe(true);
    expect(isSlashCommand('  /compact now')).toBe(true);
    expect(isSlashCommand('a/b test')).toBe(false);
    expect(isSlashCommand('/ not a command')).toBe(false);
    expect(lastAgentChange([switched(true), { type: 'user_message', text: 'x' }, switched(false)])?.transcript).toBe(false);
    expect(lastAgentChange([])).toBeNull();
  });
});

describe('instructionsDue', () => {
  const said = (text: string): AgentEvent => ({ type: 'user_message', text });
  const ended = (more: { promptDropped?: true; isError?: boolean } = {}): AgentEvent => ({ type: 'result', subtype: 'success', isError: false, ...more });
  const dropped = ended({ promptDropped: true });
  const gone: AgentEvent = { type: 'process_exit' };

  it('is over once the agent has kept a message that carried them', () => {
    expect(instructionsDue([])).toBe(true);
    expect(instructionsDue([said('a')])).toBe(true);
    expect(instructionsDue([said('a'), dropped])).toBe(true);
    expect(instructionsDue([said('a'), dropped, said('b'), ended()])).toBe(false);
    expect(instructionsDue([said('a'), ended(), gone, said('b'), dropped])).toBe(false);
    // Older threads don't say whether a failed message was kept.
    expect(instructionsDue([said('a'), ended({ isError: true })])).toBe(false);
  });

  it("isn't over for a command, or a turn cut off, with a good turn after it", () => {
    expect(instructionsDue([said('/review'), ended()])).toBe(true);
    expect(instructionsDue([said('a'), gone, said('/review'), ended()])).toBe(true);
    expect(instructionsDue([said('a'), dropped, said('/review'), ended()])).toBe(true);
  });

  it('starts again with a new conversation, and when the thread comes to the agent', () => {
    const before = [said('a'), ended()];
    expect(instructionsDue([...before, { type: 'status', message: 'afresh', newConversation: true }])).toBe(true);
    expect(instructionsDue([...before, { ...switched(false), returned: true }, said('b'), dropped])).toBe(true);
    expect(instructionsDue([...before, { ...switched(false), returned: true }, said('b'), ended()])).toBe(false);
  });
});

/** The note for a switch that comes after `events`. */
const handoffTranscript = (events: AgentEvent[], event: ReturnType<typeof switched>, attachmentsDir?: string) =>
  handoffNote([...events, event], events.length, { attachmentsDir })!;

describe('handoffNote', () => {
  it('gives the path of what was attached to an answer', () => {
    const note = handoffTranscript([
      { type: 'user_message', text: 'hi', uuid: 'u1' },
      { type: 'permission_resolved', requestId: 'r', toolUseId: 't', decision: 'deny', images: [{ file: 'aa.png', name: 'shot.png' }] },
    ], switched(true), '/att');
    expect(note).toMatch(/shot\.png: .att.aa\.png/);
  });

  it('has the messages and replies, who gave them, and the files changed, without tool output', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'Add a README', uuid: 'u1' },
      { type: 'assistant_text', text: 'Writing it now.', uuid: 'a1' },
      { type: 'assistant_tool_use', toolName: 'Write', toolInput: { file_path: '/wt/README.md', content: 'secret tool content' }, toolUseId: 't1', uuid: 'a2' },
      { type: 'tool_result', toolUseId: 't1', content: 'tool output here', isError: false },
      { type: 'assistant_tool_use', toolName: 'Read', toolInput: { file_path: '/wt/package.json' }, toolUseId: 't2', uuid: 'a3' },
      { type: 'assistant_text', text: 'Done.', uuid: 'a4' },
      { type: 'assistant_text', text: 'subagent chatter', uuid: 'a5', parentToolUseId: 't9' },
    ];
    const text = handoffTranscript(events, switched(true));

    expect(text).toContain('it started with Claude Agent');
    expect(text).toContain('[1] User: Add a README');
    expect(text).toContain('[2] Claude Agent: Writing it now.\nDone.');
    expect(text).toContain('Files changed so far: /wt/README.md');
    expect(text).not.toContain('package.json');
    expect(text).not.toContain('tool output here');
    expect(text).not.toContain('secret tool content');
    expect(text).not.toContain('subagent chatter');
  });

  it('leaves out the message it leads, sent just before the switch', () => {
    const events: AgentEvent[] = [{ type: 'user_message', text: 'one', uuid: 'u1' }, { type: 'user_message', text: 'two', uuid: 'u2' }, switched(true)];
    const text = handoffNote(events, 2, { sending: 'u2' })!;
    expect(text).toContain('User: one');
    expect(text).not.toContain('two');
  });

  it('names what was attached for a message sent with nothing typed', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: '', uuid: 'u1', images: [{ file: `${'a'.repeat(32)}.png`, name: 'shot.png' }] },
    ];
    expect(handoffTranscript(events, switched(true))).toContain('User: [shot.png]');
  });

  it('names each agent for its own turns after an earlier switch', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'one' },
      { type: 'assistant_text', text: 'from claude', uuid: 'a1' },
      switched(true),
      { type: 'user_message', text: 'two' },
      { type: 'assistant_text', text: 'from gemini', uuid: 'a2' },
    ];
    const text = handoffTranscript(events, switched(true, 'Gemini CLI', 'OpenCode'));
    expect(text).toContain('Claude Agent: from claude');
    expect(text).toContain('Gemini CLI: from gemini');
  });

  it('lists the images and files the user attached with the paths of their saved copies', () => {
    const dir = path.join('C:', 'att', 's1');
    const events: AgentEvent[] = [
      {
        type: 'user_message', text: 'Read these', uuid: 'u1',
        images: [{ file: `${'a'.repeat(32)}.png`, name: 'shot.png' }],
        files: [{ file: `${'b'.repeat(32)}.pdf`, name: 'spec.pdf', mediaType: 'application/pdf', size: 10 }],
      },
      { type: 'tool_result', toolUseId: 't1', content: '', images: [{ file: `${'c'.repeat(32)}.png` }] },
    ];
    const text = handoffTranscript(events, switched(true), dir);

    expect(text).toContain([
      'Files the user attached, saved outside the project (open them by the absolute path given):',
      `- shot.png: ${path.join(dir, `${'a'.repeat(32)}.png`)}`,
      `- spec.pdf: ${path.join(dir, `${'b'.repeat(32)}.pdf`)}`,
    ].join('\n'));
    // A tool's screenshot isn't something the user attached.
    expect(text).not.toContain('c'.repeat(32));
  });

  it('leaves the list out without a folder to give paths in', () => {
    const events: AgentEvent[] = [{ type: 'user_message', text: 'x', files: [{ file: 'f', name: 'spec.pdf', mediaType: '', size: 1 }] }];
    expect(handoffTranscript(events, switched(true))).not.toContain('Files the user attached');
  });

  it('keeps the newest messages whole when the thread is long, and says which to look up', () => {
    const events: AgentEvent[] = Array.from({ length: 60 }, (_, i) => ({ type: 'user_message', text: `message ${i} ${'x'.repeat(3000)} end ${i}` }));
    const text = handoffTranscript(events, switched(true));
    expect(text).toContain('[messages 1 to 50 left out: read what you need of them with the thread_read tool (grove-thread)]');
    expect(text).toContain('[60] User: message 59');
    expect(text).toContain('end 59');
    expect(text).toContain('end 50');
    expect(text).not.toContain('message 49 ');
    expect(text.length).toBeLessThan(HANDOFF_DEFAULT_CHARS + 2_000);
  });

  it('cuts only a message that would push out the rest', () => {
    const events: AgentEvent[] = [{ type: 'user_message', text: 'the plan' }, { type: 'user_message', text: 'log '.repeat(20_000) }];
    const text = handoffTranscript(events, switched(true));
    expect(text).toContain('[1] User: the plan');
    expect(text).toContain('[cut here: thread_read with from: 2 gives all of it]');
    expect(text.length).toBeLessThan(HANDOFF_DEFAULT_CHARS);
  });

  it('cuts between whole characters', () => {
    for (const lead of ['', 'a']) {
      expect(handoffTranscript([{ type: 'user_message', text: `${lead}${'😀'.repeat(40_000)}` }], switched(true))).not.toMatch(HALF);
    }
  });

  it('cuts the files attached to a message before what was typed, the longest first', () => {
    const typed = `Find out why it fails. ${'Mind the retries. '.repeat(100)}Then fix it.`;
    const sent = [buildContentBlock('file', 'app.log', 'log '.repeat(25_000)), buildContentBlock('file', 'notes.md', 'short notes'), typed].join('\n\n');
    const text = handoffTranscript([{ type: 'user_message', text: 'the plan' }, { type: 'user_message', text: sent }], switched(true));
    expect(text).toContain(typed);
    expect(text).toContain('[app.log is cut here: thread_read with from: 2 gives all of it]');
    expect(text).toContain('short notes\n</file>');
    expect(text).toContain('[1] User: the plan');
    expect(text.length).toBeLessThan(HANDOFF_DEFAULT_CHARS);
  });

  it('is sized to the context of the model that gets it', () => {
    expect(handoffChars(undefined)).toBe(HANDOFF_DEFAULT_CHARS);
    expect(handoffChars(32_000)).toBe(12_800);
    expect(handoffChars(200_000)).toBe(80_000);
    expect(handoffChars(1_000_000)).toBe(HANDOFF_MAX_CHARS);
    const events: AgentEvent[] = Array.from({ length: 60 }, (_, i) => ({ type: 'user_message', text: `message ${i} ${'x'.repeat(1000)}` }));
    const small = handoffNote([...events, switched(true)], 60, { contextWindow: 32_000 })!;
    const big = handoffNote([...events, switched(true)], 60, { contextWindow: 200_000 })!;
    expect(small.length).toBeLessThan(14_000);
    expect(big).toContain('message 0 ');
  });

  describe('for an agent that comes back', () => {
    const away = { ...switched(true), fromSession: 's1' };
    const back = { ...switched(true, 'Gemini CLI', 'Claude Agent'), from: 'gemini-cli', to: 'claude-code', returned: true as const };
    const fresh: AgentEvent = { type: 'status', message: 'Switched', newConversation: true };
    const own: AgentEvent[] = [{ type: 'user_message', text: 'one' }, { type: 'assistant_text', text: 'claude did one', uuid: 'a1' }];
    const meanwhile: AgentEvent[] = [{ type: 'user_message', text: 'two' }, { type: 'assistant_text', text: 'gemini did two', uuid: 'g1' }];

    it('has only what was said since its last turn, numbered as in the thread', () => {
      const history = [...own, away, fresh, ...meanwhile, back];
      const text = handoffNote(history, history.length - 1)!;
      expect(text).toContain('while you were away the user ran it on Gemini CLI');
      expect(text).toContain('[3] User: two\n\n[4] Gemini CLI: gemini did two');
      expect(text).not.toContain('claude did one');
    });

    it('has a message the agent may never have had, sent after its last reply', () => {
      const history: AgentEvent[] = [...own, { type: 'user_message', text: 'use Postgres' }, away, fresh, ...meanwhile, back];
      const text = handoffNote(history, history.length - 1)!;
      expect(text).toContain('[3] User: use Postgres');
      expect(text).not.toContain('claude did one');
    });

    it('is the whole transcript when written for a session that may be gone', () => {
      const history = [...own, away, fresh, ...meanwhile, back];
      expect(handoffNote(history, history.length - 1, { afresh: true })).toContain('claude did one');
    });

    it('is nothing when nothing was said', () => {
      const history = [...own, away, fresh, back];
      expect(handoffNote(history, history.length - 1)).toBeNull();
    });

    it('goes back to its last turn, not to a visit it never replied in', () => {
      const history: AgentEvent[] = [...own, away, fresh, ...meanwhile, back, { ...away }, fresh, { type: 'user_message', text: 'three' }, back];
      const text = handoffNote(history, history.length - 1)!;
      expect(text).toContain('gemini did two');
      expect(text).toContain('User: three');
      expect(text).not.toContain('claude did one');
    });

    describe('and never got the transcript it was due the time before', () => {
      const due = { ...away, tracked: true as const };
      const backAgain = { ...due, returned: true as const };
      const ended = (more = {}): AgentEvent => ({ type: 'result', subtype: 'success', isError: false, ...more });
      const note = (visit: AgentEvent[], went: AgentEvent = due) => {
        const history = [...own, went, fresh, ...visit, back, { type: 'user_message', text: 'three' } as const, backAgain];
        return handoffNote(history, history.length - 1)!;
      };

      it('has all of it, though it answered a command meanwhile', () => {
        expect(note([{ type: 'user_message', text: '/review' }, meanwhile[1], ended()])).toMatch(/User: one[\s\S]*User: \/review[\s\S]*User: three/);
      });

      it('has all of it when the turn that carried it may be forgotten', () => {
        expect(note([...meanwhile, ended({ isError: true, promptDropped: true })])).toContain('claude did one');
      });

      it('has only what was said since once a turn took it', () => {
        const text = note([...meanwhile, ended({ tookTranscript: true })]);
        expect(text).toContain('User: three');
        expect(text).not.toContain('claude did one');
        expect(text).not.toContain('gemini did two');
        expect(text).toContain('what was said since your last turn');
      });

      it('goes by its replies in a thread from before turns recorded that', () => {
        expect(note([...meanwhile, ended()], away)).not.toContain('claude did one');
      });

      it('goes back to where it stood then, and says its own turns are in there', () => {
        const visit: AgentEvent[] = [...own, due, fresh, ...meanwhile, ended({ tookTranscript: true }), back, { type: 'user_message', text: 'three' }, backAgain];
        const history: AgentEvent[] = [...visit, { type: 'user_message', text: '/review' }, { type: 'assistant_text', text: 'reviewed', uuid: 'g2' }, ended(), back, backAgain];
        const text = handoffNote(history, history.length - 1)!;
        expect(text).toMatch(/User: three[\s\S]*User: \/review/);
        expect(text).not.toContain('gemini did two');
        expect(text).toContain('what you may have missed, with your own turns since then');
      });
    });

    it('starts at a message it may have forgotten, though it had begun to answer', () => {
      const dropped: AgentEvent = { type: 'result', subtype: 'success', isError: true, promptDropped: true };
      const history: AgentEvent[] = [...own, { type: 'result', subtype: 'success', isError: false }, { type: 'user_message', text: 'use Postgres' },
        { type: 'assistant_text', text: 'Right', uuid: 'a2' }, dropped, away, fresh, ...meanwhile, back];
      const text = handoffNote(history, history.length - 1)!;
      expect(text).toContain('User: use Postgres');
      expect(text).not.toContain('claude did one');
    });

    it('is the whole transcript when its session turned out to be gone', () => {
      const history: AgentEvent[] = [...own, away, fresh, ...meanwhile, back, { type: 'user_message', text: 'go on' }, fresh];
      const text = handoffNote(history, 7)!;
      expect(text).toContain('claude did one');
      expect(text).toContain('it started with Claude Agent');
    });
  });
});

describe('readThread', () => {
  const said: AgentEvent[] = [
    { type: 'user_message', text: 'one' }, { type: 'assistant_text', text: 'two', uuid: 'a1' }, { type: 'user_message', text: 'three' },
    switched(true),
    { type: 'user_message', text: 'after the switch' },
  ];

  it('gives the messages from before the switch, by the numbers in the transcript', () => {
    expect(readThread(said, {})).toBe('[1] User: one\n\n[2] Claude Agent: two\n\n[3] User: three');
    expect(readThread(said, { from: 2, to: 2 })).toBe('[2] Claude Agent: two');
    expect(readThread(said, { from: 4 })).toContain('There is no message 4');
    expect(readThread([], {})).toContain('no messages');
  });

  it('gives a long read in parts that lose nothing', () => {
    const long = Array.from({ length: 20_000 }, (_, i) => `${i}`).join(' ');
    const history: AgentEvent[] = [{ type: 'user_message', text: 'short' }, { type: 'user_message', text: long }, switched(true)];
    expect(readThread(history, {})).toBe('[1] User: short\n\n[More: call thread_read with from: 2]');
    let got = '';
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const part = readThread(history, { from: 2, offset });
      const next = /\n\n\[Message 2 goes on: call thread_read with from: 2, offset: (\d+)\]$/.exec(part);
      got += part.slice('[2] User: '.length, next?.index);
      expect(part.length).toBeLessThan(THREAD_READ_CHARS + 200);
      offset = next ? Number(next[1]) : undefined;
    }
    expect(got).toBe(long);
  });

  it('gives a long read in parts of whole characters', () => {
    const long = `a${'😀'.repeat(THREAD_READ_CHARS)}`;
    const history: AgentEvent[] = [{ type: 'user_message', text: long }, switched(true)];
    const first = readThread(history, {});
    expect(first).not.toMatch(HALF);
    const next = Number(/offset: (\d+)\]$/.exec(first)![1]);
    expect(readThread(history, { offset: next })).not.toMatch(HALF);
    expect(next).toBe(THREAD_READ_CHARS - 1);
  });

  it('is only for an agent the user agreed to send the transcript to', () => {
    expect(canReadThread(said)).toBe(true);
    expect(canReadThread([...said, switched(false)])).toBe(false);
    expect(canReadThread([{ type: 'user_message', text: 'x' }])).toBe(false);
  });
});

describe('what the user kept from an agent', () => {
  const turn = (text: string): AgentEvent => ({ type: 'user_message', text });
  const move = (from: string, to: string, transcript: boolean, returned?: true): AgentEvent =>
    ({ type: 'agent_changed', from, to, fromName: from, toName: to, transcript, ...(returned && { returned }) });
  const history: AgentEvent[] = [
    turn('private to x'), move('x', 'y', false), turn('asked y'), { type: 'assistant_text', text: 'y replied', uuid: 'y1' },
    move('y', 'x', true, true), turn('asked x'), move('x', 'y', true, true),
  ];

  it('stays kept when it comes back with the transcript', () => {
    expect(handoffNote(history, 6)).toContain('asked x');
    expect(handoffNote(history, 6)).not.toContain('private to x');
    expect(readThread(history, {})).toBe('[2] User: asked y\n\n[3] y: y replied\n\n[4] User: asked x');
    expect(readThread(history, { from: 3, to: 3 })).toBe('[3] y: y replied');
  });

  it('even when it comes back without its session', () => {
    const afresh = [...history.slice(0, 6), move('x', 'y', true)];
    const text = handoffNote(afresh, 6)!;
    expect(text).toContain('asked y');
    expect(text).toContain('the part of it the user chose to send you');
    expect(text).not.toContain('private to x');
    expect(readThread(afresh, {})).not.toContain('private to x');
  });

  it('even when its session turned out to be gone', () => {
    const text = handoffNote([...history, { type: 'status', message: 'afresh', newConversation: true }], 6)!;
    expect(text).toContain('asked y');
    expect(text).not.toContain('private to x');
  });
});

describe('what background work may see', () => {
  const turn = (text: string): AgentEvent => ({ type: 'user_message', text });
  const move = (from: string, to: string, transcript: boolean, returned?: true): AgentEvent =>
    ({ type: 'agent_changed', from, to, fromName: from, toName: to, transcript, ...(returned && { returned }) });
  const texts = (events: AgentEvent[]) => events.flatMap((e) => (e.type === 'user_message' ? [e.text] : []));

  it('is what the agent had, and what the user agreed to send it', () => {
    const kept = [turn('for x'), move('x', 'y', false), turn('for y')];
    expect(texts(eventsAgentMaySee([turn('for x')]))).toEqual(['for x']);
    expect(texts(eventsAgentMaySee(kept))).toEqual(['for y']);
    expect(texts(eventsAgentMaySee([...kept, move('y', 'z', true)]))).toEqual(['for x', 'for y']);
    const back = [...kept, move('y', 'x', false, true), turn('x again')];
    expect(texts(eventsAgentMaySee(back))).toEqual(['for x', 'x again']);
    // Back on y with the transcript: still not what was kept from it.
    expect(texts(eventsAgentMaySee([...back, move('x', 'y', true, true)]))).toEqual(['for y', 'x again']);
  });

  it('stays marked after a /clear when some was kept from it', () => {
    const kept = [turn('for x'), move('x', 'y', false), turn('for y')];
    const cleared = clearedHistory(kept);
    expect(cleared).toEqual([expect.objectContaining({ type: 'agent_changed', to: 'y', transcript: false })]);
    expect(clearedHistory([...cleared, turn('more')])).toHaveLength(1);
    expect(clearedHistory([turn('for x'), move('x', 'y', true), turn('for y')])).toEqual([]);
    expect(clearedHistory([turn('for x')])).toEqual([]);
  });
});

describe('eventsSinceAgentChange', () => {
  it('keeps only what came after the last switch, for background tasks on the new agent', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'private to claude' },
      switched(false),
      { type: 'user_message', text: 'for gemini' },
    ];
    expect(eventsSinceAgentChange(events)).toEqual([{ type: 'user_message', text: 'for gemini' }]);
    expect(eventsSinceAgentChange(events.slice(0, 1))).toEqual(events.slice(0, 1));
    expect(JSON.stringify(goalInputFromEvents(events))).not.toContain('private to claude');
  });
});
