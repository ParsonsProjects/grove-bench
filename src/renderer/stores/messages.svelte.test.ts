import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { flushSync } from 'svelte';
import { IDLE_TURN, mockGroveBench } from '../__mocks__/setup.js';

import { messageStore, settlePrompts, TAKE_BACK_MS, type ChatUserMessage } from './messages.svelte.js';
import { userMessageLabel } from '../lib/message-label.js';
import { loadQueues, saveFirstMessage } from '../lib/queue-storage.js';
import { formatResetTime } from '../lib/reset-time.js';
import { sayError } from '../lib/os-notify.js';
import { MAX_TOTAL_SIZE } from '../lib/file-attachments.js';
import { store as sessionStore } from './sessions.svelte.js';
import { announcer } from './announcer.svelte.js';
import { checkpointStore } from './checkpoints.svelte.js';
import { gitStatusStore } from './gitStatus.svelte.js';
import { backgroundTaskStore } from './backgroundTask.svelte.js';
import { rateLimitStore } from './rateLimit.svelte.js';
import { usageStore } from './usage.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { previewStore } from './preview.svelte.js';
import { promptStash } from './promptStash.svelte.js';
import { unsentStore } from './unsent.svelte.js';
import type { AgentEvent } from '../../shared/types.js';
import { CONTROL_IDS } from '../../shared/types.js';
import { CONTINUE_PROMPT } from '../../shared/cut-off.js';

const SID = 'test-session';
/** What goes along with each message: the uuid the history is to have it under. */
const SENT = { uuid: expect.any(String) };
/** Main has logged the message sent last. */
const logLastSent = () => {
  const [, text, , , opts] = vi.mocked(mockGroveBench.sendMessage).mock.calls.at(-1)!;
  messageStore.ingestEvent(SID, { type: 'user_message', text, uuid: opts!.uuid });
  return opts!.uuid!;
};

beforeEach(() => {
  vi.clearAllMocks();
  // Each test starts from a clean store: state left by an earlier test
  // (a stop in progress, a buffered stream, a mode the user set) changes
  // what the next one sees.
  messageStore.destroyAllSessions();
  promptStash.clear(SID);
  sessionStore.sessions = [];
  // Clear messages for our test session
  messageStore.messagesBySession = {};
  messageStore.streamingText = {};
  messageStore.streamingThinking = {};
  messageStore.isRunning = {};
  messageStore.isReady = {};
  messageStore.activityBySession = {};
  messageStore.toolProgressBySession = {};
  messageStore.modeBySession = {};
  messageStore.modelBySession = {};
  messageStore.usageBySession = {};
  rateLimitStore.bySession = {};
  messageStore.promptSuggestionBySession = {};
  backgroundTaskStore.tasksBySession = {};
  messageStore.contextWindowBySession = {};
  messageStore.controlsBySession = {};
  messageStore.rewindDialogOpen = {};
  messageStore.paginationBySession = {};
  messageStore.queuedBySession = {};
  messageStore.queuePausedBySession = {};
  messageStore.viewModeBySession = {};
  settingsStore.current = { ...settingsStore.current, defaultActivityView: 'summary' };
});

describe('view mode', () => {
  it('falls back to the global default when the session has not chosen one', () => {
    expect(messageStore.getViewMode(SID)).toBe('summary');
    settingsStore.current = { ...settingsStore.current, defaultActivityView: 'focus' };
    expect(messageStore.getViewMode(SID)).toBe('focus');
  });

  it('keeps a per-session choice over the global default', () => {
    settingsStore.current = { ...settingsStore.current, defaultActivityView: 'focus' };
    messageStore.setViewMode(SID, 'detailed');
    expect(messageStore.getViewMode(SID)).toBe('detailed');
    // A different session still follows the default.
    expect(messageStore.getViewMode('other')).toBe('focus');
  });

  it('tracks a later change to the default for sessions that never overrode it', () => {
    messageStore.setViewMode(SID, 'detailed');
    settingsStore.current = { ...settingsStore.current, defaultActivityView: 'focus' };
    expect(messageStore.getViewMode(SID)).toBe('detailed');
    expect(messageStore.getViewMode('fresh')).toBe('focus');
  });
});

describe('ingestEvent — system_init', () => {
  it('does not push control values back to main — main owns them and re-applies at query start', () => {
    messageStore.controlsBySession[SID] = {
      descriptors: [{ id: 'thinking', label: 'Thinking', default: 'high', options: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] }],
      values: { thinking: 'low' },
    };

    messageStore.ingestEvent(SID, {
      type: 'system_init',
      sessionId: SID,
      model: 'test-model-v1',
      tools: [],
    });

    expect(messageStore.getControlValue(SID, 'thinking')).toBe('low');
    expect(mockGroveBench.setControl).not.toHaveBeenCalled();
  });

  it('marks session as ready and not running', () => {
    messageStore.ingestEvent(SID, {
      type: 'system_init',
      sessionId: SID,
      model: 'test-model-v1',
      tools: ['Read', 'Edit'],
    });

    expect(messageStore.getIsReady(SID)).toBe(true);
    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(messageStore.getModel(SID)).toBe('test-model-v1');
  });

  it('keeps isRunning when a user message is already in flight (stop → resend → respawn)', () => {
    // User pressed Stop (process killed), then submitted a follow-up before the
    // respawned query connected. addUserMessage sets the optimistic working
    // state; the respawn's system_init must NOT clear it, or the indicator
    // flickers off until the first token streams.
    messageStore.addUserMessage(SID, 'follow-up after stop');
    expect(messageStore.getIsRunning(SID)).toBe(true);

    messageStore.ingestEvent(SID, {
      type: 'system_init',
      sessionId: SID,
      model: 'opus',
      tools: [],
    });

    expect(messageStore.getIsReady(SID)).toBe(true);
    expect(messageStore.getIsRunning(SID)).toBe(true);

    // Once the turn completes, the working state clears as normal.
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'success' } as AgentEvent);
    expect(messageStore.getIsRunning(SID)).toBe(false);
  });

  it('pushes a system message with model name', () => {
    messageStore.ingestEvent(SID, {
      type: 'system_init',
      sessionId: SID,
      model: 'opus',
      tools: [],
    });

    const msgs = messageStore.getMessages(SID);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].kind).toBe('system');
    expect((msgs[0] as any).text).toContain('opus');
  });

  it('empties the thread when the agent says it did a /clear, whether it connects again before or after', () => {
    const init = { type: 'system_init' as const, sessionId: SID, model: 'opus', tools: [] };
    messageStore.addUserMessage(SID, 'hello');
    messageStore.sendCommand(SID, '/clear');
    messageStore.ingestEvent(SID, init);
    expect(messageStore.getMessages(SID)).toHaveLength(3);

    messageStore.ingestEvent(SID, { type: 'conversation_cleared' });
    messageStore.ingestEvent(SID, init);

    expect(messageStore.getMessages(SID)).toMatchObject([{ kind: 'system', text: 'Thread cleared' }, { kind: 'system', text: 'Connected to opus' }]);
  });

  it('resets pagination state after /clear', () => {
    // Simulate having loaded a partial page (300 older events remain)
    messageStore.paginationBySession[SID] = { totalCount: 500, loadedFromIndex: 300, loading: false };

    messageStore.ingestEvent(SID, { type: 'conversation_cleared' });

    // Pagination should be fully reset — no older events to load
    expect(messageStore.hasOlderEvents(SID)).toBe(false);
    expect(messageStore.olderEventCount(SID)).toBe(0);
  });

  it('drops the checkpoint selection after /clear but keeps the list (refs survive a clear)', () => {
    // Simulate checkpoints existing for this session
    checkpointStore.checkpointsBySession[SID] = [
      { uuid: 'uuid-1', turn: 1, ref: 'refs/grove/checkpoints/s/turn/1' },
    ];
    checkpointStore.selectedBySession[SID] = 'uuid-1';
    const refresh = vi.spyOn(checkpointStore, 'scheduleRefresh');

    messageStore.ingestEvent(SID, { type: 'conversation_cleared' });

    expect(checkpointStore.getCheckpoints(SID)).toHaveLength(1);
    expect(checkpointStore.getSelected(SID)).toBeNull();
    // The list is re-read for the clear marker main records
    expect(refresh).toHaveBeenCalledWith(SID);
    refresh.mockRestore();
  });

  it("leaves what the agent has to main: a report, replayed or live, doesn't set it", () => {
    // A replayed report may be older than what main sent; a live one comes
    // from main too (AGENT_SYSTEM_INFO_CHANGED).
    const info = { tools: ['Read'], agents: [], skills: ['commit'], slashCommands: ['commit'], mcpServers: [] };
    messageStore.setSystemInfo(SID, info);
    const report = { type: 'system_init' as const, sessionId: SID, model: 'opus', tools: ['Edit'], skills: ['old'], slashCommands: ['old'] };
    messageStore.replayEvents(SID, [report]);
    messageStore.ingestEvent(SID, report);

    expect(messageStore.getSystemInfo(SID)).toEqual(info);
  });
});

describe('ingestEvent — text streaming', () => {
  it('keeps the messages before a new one as they are, not behind a proxy each', () => {
    const first = { kind: 'user' as const, id: 'u1', text: 'hi' };
    messageStore.messagesBySession = { [SID]: [first] };
    messageStore.ingestEvent(SID, { type: 'assistant_tool_use', toolName: 'Read', toolInput: {}, toolUseId: 't1', uuid: 'c1' });
    messageStore.ingestEvent(SID, { type: 'tool_result', toolUseId: 't1', content: 'ok', isError: false });
    expect(messageStore.getMessages(SID)).toHaveLength(2);
    expect(messageStore.getMessages(SID)[0]).toBe(first);
  });

  it('accumulates partial_text into streaming buffer', () => {
    messageStore.ingestEvent(SID, { type: 'partial_text', text: 'Hello ' });
    messageStore.ingestEvent(SID, { type: 'partial_text', text: 'world' });

    // Deltas are coalesced: nothing reactive changes until the flush tick.
    expect(messageStore.getStreamingText(SID)).toBe('');
    messageStore.flushStreamBuffers();
    expect(messageStore.getStreamingText(SID)).toBe('Hello world');
    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('keeps a stopped reply in one piece, buffered tail included', () => {
    const id = 'stop-fragment';
    vi.useFakeTimers();
    try {
      messageStore.ingestEvent(id, { type: 'partial_text', text: 'Hello ' });
      messageStore.flushStreamBuffers();
      messageStore.ingestEvent(id, { type: 'partial_text', text: 'world' });

      messageStore.markSessionStopped(id);
      vi.advanceTimersByTime(200);

      const texts = messageStore.getMessages(id).filter((m) => m.kind === 'text').map((m) => (m as { text: string }).text);
      expect(texts).toEqual(['Hello world']);
      expect(messageStore.getStreamingText(id)).toBe('');
    } finally {
      vi.useRealTimers();
      messageStore.destroySession(id);
    }
  });

  describe('a reply shown in part before the whole of it comes', () => {
    const ev = (e: Record<string, unknown>) => e as unknown as AgentEvent;
    const user = (text: string) => ev({ type: 'user_message', text, uuid: `u-${text}` });
    const partial = (text: string) => { messageStore.ingestEvent(SID, { type: 'partial_text', text }); messageStore.flushStreamBuffers(); };
    const whole = ev({ type: 'assistant_text', text: 'Hello world', uuid: 'w1' });
    const kept = ev({ type: 'assistant_text', text: 'Hello ', uuid: '', unfinished: true });
    const ended = ev({ type: 'result', subtype: 'success', isError: false });
    const asks = ev({ type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: 't1', requestId: 'r1' });
    const shown = () => messageStore.getMessages(SID).map((m) => (m.kind === 'text' || m.kind === 'user' ? `${m.kind}: ${m.text}` : m.kind));
    /** Send one, as main does, with its place in the history. */
    const send = (event: AgentEvent, index: number) => (messageStore as unknown as { ingestLive(id: string, e: unknown): void }).ingestLive(SID, { event, index });
    /** What the thread shows once it is opened again on `events`. */
    const reopened = (events: AgentEvent[]) => {
      messageStore.clearSession(SID);
      messageStore.replayEvents(SID, events);
      return shown();
    };
    const textIds = () => messageStore.getMessages(SID).filter((m) => m.kind === 'text').map((m) => m.id);

    it('shows it once after a Stop, when the agent sends the whole', () => {
      send(user('go'), 0);
      partial('Hello ');
      messageStore.markSessionStopped(SID, { byUser: true });
      const [id] = textIds();
      partial('wor');
      send(whole, 1);
      send(ended, 2);
      expect(textIds()).toEqual([id]);
      expect(messageStore.getEventIndexForMessageId(SID, id)).toBe(1);
      const live = shown();
      expect(live).toEqual(['user: go', 'text: Hello world', 'result']);
      expect(reopened([user('go'), whole, ended])).toEqual(live);
    });

    it('puts it after a prompt that came in the middle of it, as when reopened', () => {
      send(user('go'), 0);
      partial('Hel');
      send(asks, 1);
      const [id] = textIds();
      partial('lo ');
      send(ev({ type: 'files_kept', reason: 'bring_back', copy: 'c' }), 2);
      partial('world');
      send(whole, 3);
      expect(textIds()).toEqual([id]);
      const live = shown();
      expect(live).toEqual(['user: go', 'permission', 'files_kept', 'text: Hello world']);
      expect(reopened([user('go'), asks, ev({ type: 'files_kept', reason: 'bring_back', copy: 'c' }), whole])).toEqual(live);
    });

    it.each([['whole', { uuid: 'w1' }], ['as far as it got', { uuid: '', unfinished: true }]])('shows it once when only its end came in, as after the window loaded part way (%s)', (_, sent) => {
      messageStore.replayEvents(SID, [user('go')]);
      partial('lo world');
      messageStore.markSessionStopped(SID, { byUser: true });
      const [id] = textIds();
      send(ev({ type: 'assistant_text', text: 'Hello world', ...sent }), 1);
      send(ended, 2);
      expect(textIds()).toEqual([id]);
      expect(shown()).toEqual(['user: go', 'text: Hello world', 'result']);
    });

    it('stays ahead of the next message while main has yet to get that', () => {
      send(user('go'), 0);
      partial('Hello ');
      messageStore.markSessionStopped(SID, { byUser: true });
      messageStore.addUserMessage(SID, 'next');
      send(whole, 1);
      expect(shown()).toEqual(['user: go', 'text: Hello world', 'user: next']);
    });

    it("becomes what main kept of it, and then the whole one where that was", () => {
      send(user('go'), 0);
      partial('Hello ');
      messageStore.markSessionStopped(SID, { byUser: true });
      const [id] = textIds();
      send(kept, 1);
      send(ended, 2);
      expect(messageStore.getIsRunning(SID)).toBe(false);
      expect(textIds()).toEqual([id]);
      expect(shown()).toEqual(['user: go', 'text: Hello ', 'result']);

      send(whole, 1);
      expect(messageStore.getIsRunning(SID)).toBe(false);
      expect(textIds()).toEqual([id]);
      expect(shown()).toEqual(['user: go', 'text: Hello world', 'result']);
      expect(messageStore.getMessages(SID)[1]).toMatchObject({ uuid: 'w1' });
    });

    it('takes the whole one after the thread was opened again', () => {
      messageStore.replayEvents(SID, [user('go'), kept, ended]);
      send(whole, 1);
      expect(shown()).toEqual(['user: go', 'text: Hello world', 'result']);
    });

    it.each([
      ['the whole one', [user('go'), whole, user('next')]],
      ['the unfinished one', [user('go'), kept, user('next')]],
    ])('shows it once when both came while the history loaded, and that has %s', (_name, page) => {
      let live!: (e: AgentEvent, index: number) => void;
      vi.mocked(window.groveBench.onAgentEvent).mockImplementationOnce((_id, cb) => { live = cb; return () => {}; });
      messageStore.subscribe(SID);
      messageStore.holdLiveEvents(SID);
      live(kept, 1);
      live(user('next'), 2);
      live(whole, 1);
      messageStore.replayEvents(SID, page);
      messageStore.releaseLiveEvents(SID, page);
      expect(shown()).toEqual(['user: go', 'text: Hello world', 'user: next']);
    });

    it("doesn't take another reply for the rest of it", () => {
      send(user('go'), 0);
      partial('Hello ');
      messageStore.markSessionStopped(SID, { byUser: true });
      send(kept, 1);
      send(user('next'), 2);
      partial('Hello world');
      send(whole, 3);
      expect(shown()).toEqual(['user: go', 'text: Hello ', 'user: next', 'text: Hello world']);
    });
  });

  it('applies buffered deltas before a non-streaming event is processed', () => {
    messageStore.ingestEvent(SID, { type: 'partial_text', text: 'buffered' });
    messageStore.ingestEvent(SID, { type: 'activity', activity: 'generating' });
    expect(messageStore.getStreamingText(SID)).toBe('buffered');
  });

  it('offers a local address the agent wrote in the Preview tab', () => {
    previewStore.forget(SID);
    messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'It runs at **http://localhost:5173/**.', uuid: 'u1' });
    expect(previewStore.getDetected(SID)).toEqual(['http://localhost:5173/']);
    previewStore.forget(SID);
  });

  it('drops buffered text deltas superseded by the finalized assistant_text', () => {
    messageStore.ingestEvent(SID, { type: 'partial_text', text: 'preview' });
    messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'Final', uuid: 'u1' });
    expect(messageStore.getStreamingText(SID)).toBe('');
    messageStore.flushStreamBuffers();
    expect(messageStore.getStreamingText(SID)).toBe('');
    expect(messageStore.getMessages(SID)).toHaveLength(1);
  });

  it('clears streaming thinking when partial_text arrives', () => {
    messageStore.streamingThinking[SID] = 'thinking...';
    messageStore.ingestEvent(SID, { type: 'partial_text', text: 'hi' });
    expect(messageStore.getStreamingThinking(SID)).toBe('');
  });

  it('assistant_text clears streaming and pushes finalized message', () => {
    messageStore.streamingText[SID] = 'preview text';
    messageStore.ingestEvent(SID, {
      type: 'assistant_text',
      text: 'Final answer',
      uuid: 'uuid-1',
    });

    expect(messageStore.getStreamingText(SID)).toBe('');
    const msgs = messageStore.getMessages(SID);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].kind).toBe('text');
    expect((msgs[0] as any).text).toBe('Final answer');
  });
});

describe('ingestEvent — thinking', () => {
  it('accumulates partial_thinking', () => {
    messageStore.ingestEvent(SID, { type: 'partial_thinking', text: 'Let me ' });
    messageStore.ingestEvent(SID, { type: 'partial_thinking', text: 'think...' });

    messageStore.flushStreamBuffers();
    expect(messageStore.getStreamingThinking(SID)).toBe('Let me think...');
    expect(messageStore.getActivity(SID).activity).toBe('thinking');
  });

  it('finalized thinking clears streaming and pushes message', () => {
    messageStore.streamingThinking[SID] = 'preview';
    messageStore.ingestEvent(SID, {
      type: 'thinking',
      thinking: 'Full thought',
      uuid: 'uuid-t',
    });

    expect(messageStore.getStreamingThinking(SID)).toBe('');
    const msgs = messageStore.getMessages(SID);
    expect(msgs[0].kind).toBe('thinking');
  });

  it('keeps its uuid, which a bookmark on it is found by', () => {
    messageStore.ingestEvent(SID, { type: 'thinking', thinking: 'Hmm', uuid: 'uuid-t' });
    expect(messageStore.getMessages(SID)[0]).toMatchObject({ kind: 'thinking', uuid: 'uuid-t' });
  });

  it('skips thinking that arrived without text', () => {
    messageStore.streamingThinking[SID] = 'preview';
    messageStore.ingestEvent(SID, { type: 'thinking', thinking: '', uuid: 'uuid-t' });

    expect(messageStore.getStreamingThinking(SID)).toBe('');
    expect(messageStore.getMessages(SID)).toHaveLength(0);
  });
});

describe('ingestEvent — tool_use and tool_result', () => {
  it('pushes a pending tool_call message', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'Read',
      toolInput: { file_path: '/src/foo.ts' },
      toolUseId: 'tu-1',
      uuid: 'uuid-2',
    });

    const msgs = messageStore.getMessages(SID);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].kind).toBe('tool_call');
    const tc = msgs[0] as any;
    expect(tc.toolName).toBe('Read');
    expect(tc.pending).toBe(true);
  });

  it('flushes streaming text before tool_use', () => {
    messageStore.streamingText[SID] = 'partial answer';
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'Read',
      toolInput: {},
      toolUseId: 'tu-2',
      uuid: 'uuid-3',
    });

    // Streaming text flushed as a text message, then tool call added
    const msgs = messageStore.getMessages(SID);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].kind).toBe('text');
    expect(msgs[1].kind).toBe('tool_call');
  });

  it('tool_result resolves the matching pending tool_call', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolUseId: 'tu-3',
      uuid: 'uuid-4',
    });

    messageStore.ingestEvent(SID, {
      type: 'tool_result',
      toolUseId: 'tu-3',
      content: 'file1.ts\nfile2.ts',
      isError: false,
    });

    const msgs = messageStore.getMessages(SID);
    const tc = msgs[0] as any;
    expect(tc.pending).toBe(false);
    expect(tc.result).toBe('file1.ts\nfile2.ts');
    expect(tc.isError).toBe(false);
  });

  it('tool_result keeps the images the tool returned', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'mcp__grove-preview__screenshot',
      toolInput: {},
      toolUseId: 'tu-shot',
      uuid: 'uuid-shot',
    });
    const images = [{ file: 'b'.repeat(32) + '.png' }];
    messageStore.ingestEvent(SID, { type: 'tool_result', toolUseId: 'tu-shot', content: '', images });

    const tc = messageStore.getMessages(SID)[0] as any;
    expect(tc.pending).toBe(false);
    expect(tc.images).toEqual(images);
  });

  it('mode-changing tool_use does NOT sync mode (mode_sync events handle it)', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'EnterPlanMode',
      toolInput: {},
      toolUseId: 'tu-plan',
      uuid: 'u-plan',
    });

    // Mode stays 'default' — only mode_sync events change it
    expect(messageStore.getMode(SID)).toBe('default');
  });

  it('any tool_use does NOT sync mode (mode_sync events handle it)', () => {
    messageStore.modeBySession[SID] = 'plan';
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'ExitPlanMode',
      toolInput: {},
      toolUseId: 'tu-exit',
      uuid: 'u-exit',
    });

    // Mode stays 'plan' — only mode_sync events change it
    expect(messageStore.getMode(SID)).toBe('plan');
  });
});

describe('ingestEvent — subagent events', () => {
  const agentCall: AgentEvent = {
    type: 'assistant_tool_use', toolName: 'Agent', toolInput: { description: 'Find the burst' }, toolUseId: 'tu-agent', uuid: 'u1',
  };
  const sub = (event: object) => ({ ...event, parentToolUseId: 'tu-agent' }) as AgentEvent;

  it('keeps a subagent\'s text, thinking and tool calls under its Agent call, out of the thread', () => {
    messageStore.ingestEvent(SID, agentCall);
    messageStore.ingestEvent(SID, sub({ type: 'thinking', thinking: 'Where is it scheduled?', uuid: 's1' }));
    messageStore.ingestEvent(SID, sub({ type: 'assistant_tool_use', toolName: 'Grep', toolInput: { pattern: 'cron' }, toolUseId: 'tu-grep', uuid: 's2' }));
    messageStore.ingestEvent(SID, sub({ type: 'assistant_text', text: 'I sent the report to your caller.', uuid: 's3' }));

    const msgs = messageStore.getMessages(SID);
    expect(msgs.map((m) => [m.kind, 'parentToolUseId' in m ? m.parentToolUseId : undefined])).toEqual([
      ['tool_call', undefined],
      ['thinking', 'tu-agent'],
      ['tool_call', 'tu-agent'],
      ['text', 'tu-agent'],
    ]);
  });

  it('leaves the main agent\'s live reply alone', () => {
    messageStore.ingestEvent(SID, { type: 'partial_text', text: 'The cause ' });
    messageStore.ingestEvent(SID, sub({ type: 'assistant_text', text: 'subagent note', uuid: 's1' }));
    messageStore.ingestEvent(SID, { type: 'partial_text', text: 'is the cron job' });
    messageStore.ingestEvent(SID, sub({ type: 'assistant_tool_use', toolName: 'Grep', toolInput: {}, toolUseId: 'tu-grep', uuid: 's2' }));
    messageStore.flushStreamBuffers();

    // Neither dropped part of the reply nor cut it short into a message.
    expect(messageStore.getStreamingText(SID)).toBe('The cause is the cron job');
    expect(messageStore.getMessages(SID).filter((m) => !('parentToolUseId' in m && m.parentToolUseId))).toEqual([]);
  });

  it('does not mark an idle conversation running: a background subagent outlives the turn', () => {
    messageStore.ingestEvent(SID, sub({ type: 'assistant_tool_use', toolName: 'Grep', toolInput: {}, toolUseId: 'tu-grep', uuid: 's1' }));
    messageStore.ingestEvent(SID, sub({ type: 'assistant_text', text: 'note', uuid: 's2' }));
    messageStore.ingestEvent(SID, sub({ type: 'thinking', thinking: 'hmm', uuid: 's3' }));

    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(messageStore.getActivity(SID).activity).not.toBe('tool_starting');
  });

  it('settles a subagent\'s tool call with its result', () => {
    messageStore.ingestEvent(SID, sub({ type: 'assistant_tool_use', toolName: 'Grep', toolInput: {}, toolUseId: 'tu-grep', uuid: 's1' }));
    messageStore.ingestEvent(SID, sub({ type: 'tool_result', toolUseId: 'tu-grep', content: 'serverless.ts:12' }));

    expect(messageStore.getMessages(SID)[0]).toMatchObject({ kind: 'tool_call', pending: false, result: 'serverless.ts:12', parentToolUseId: 'tu-agent' });
  });

  it('names the subagent each pending call runs in or starts, for the status bar', () => {
    messageStore.ingestEvent(SID, { ...agentCall, toolInput: { description: 'Find the burst', subagent_type: 'Explore' } });
    messageStore.ingestEvent(SID, sub({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'ls' }, toolUseId: 'tu-bash', uuid: 's1' }));
    messageStore.ingestEvent(SID, { type: 'assistant_tool_use', toolName: 'Read', toolInput: {}, toolUseId: 'tu-read', uuid: 'u2' });

    expect(messageStore.getPendingTools(SID).map(({ toolUseId, subagentCall, inSubagent }) => ({ toolUseId, subagentCall, inSubagent }))).toEqual([
      { toolUseId: 'tu-agent', subagentCall: 'tu-agent', inSubagent: undefined },
      { toolUseId: 'tu-bash', subagentCall: 'tu-agent', inSubagent: 'Explore' },
      { toolUseId: 'tu-read', subagentCall: undefined, inSubagent: undefined },
    ]);
  });

  it('reports a background subagent as running after its Agent call returned', () => {
    messageStore.ingestEvent(SID, { type: 'task_started', taskId: 'bg-1', toolUseId: 'tu-agent', description: 'Find the burst' });
    expect(backgroundTaskStore.isRunningFor(SID, 'tu-agent')).toBe(true);
    expect(backgroundTaskStore.isRunningFor(SID, 'tu-other')).toBe(false);

    messageStore.ingestEvent(SID, {
      type: 'task_notification', taskId: 'bg-1', toolUseId: 'tu-agent', taskStatus: 'completed', summary: 'done', outputFile: '',
    });
    expect(backgroundTaskStore.isRunningFor(SID, 'tu-agent')).toBe(false);
  });
});

describe('ingestEvent — permission_request', () => {
  it('pushes permission message for normal tools', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'Bash',
      toolInput: { command: 'rm -rf /' },
      toolUseId: 'tu-perm',
      requestId: 'req-1',
    });

    const msgs = messageStore.getMessages(SID);
    expect(msgs[0].kind).toBe('permission');
    const pm = msgs[0] as any;
    expect(pm.toolName).toBe('Bash');
    expect(pm.resolved).toBe(false);
  });

  it('pushes question message for question-category tools', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'AskUserQuestion',
      toolInput: {
        questions: [{ question: 'Which framework?', header: 'Choice', options: [], multiSelect: false }],
      },
      toolUseId: 'tu-q',
      requestId: 'req-q',
      toolCategory: 'question',
    });

    const msgs = messageStore.getMessages(SID);
    expect(msgs[0].kind).toBe('question');
    const q = msgs[0] as any;
    expect(q.questions).toHaveLength(1);
    expect(q.resolved).toBe(false);
  });

  it("takes another agent's questions from its view", () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'ask_user',
      toolInput: { anything: 'else' },
      toolUseId: 'tu-q2',
      requestId: 'req-q2',
      toolCategory: 'question',
      toolView: { kind: 'question', questions: [{ question: 'Ship it?', full: 'Ship it, all of it?', options: [{ label: 'Yes' }, { label: 'No', description: 'Not yet' }] }] },
    });

    const q = messageStore.getMessages(SID).find((m) => m.kind === 'question') as any;
    expect(q.questions).toEqual([{
      question: 'Ship it?', full: 'Ship it, all of it?', header: '', multiSelect: false,
      options: [{ label: 'Yes', description: '' }, { label: 'No', description: 'Not yet' }],
    }]);
  });
});

describe('OS notification triggers', () => {
  // notifyOs only fires for sessions that are still open — register SID as one.
  beforeEach(() => {
    sessionStore.sessions = [{ id: SID, branch: 'feat/x', repoPath: 'C:/repo', status: 'running' }];
  });

  it('leaves a finished turn to be said once nothing follows it', () => {
    mockGroveBench.notify.mockClear();
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
    expect(messageStore.finishedTurn(SID)).toBe(true);
    messageStore.setIsRunning(SID, true);
    expect(messageStore.finishedTurn(SID)).toBe(false);
  });

  it('uses error wording when the turn ended with an error', () => {
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'error_during_execution', isError: true });
    expect(mockGroveBench.notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'turn_complete', body: 'Agent turn ended with an error' }),
    );
  });

  it("doesn't read out that a turn failed right after its error was, but does when more came in between", async () => {
    const settle = () => new Promise((r) => setTimeout(r));
    const fail = (message: string) => {
      messageStore.ingestEvent(SID, { type: 'error', message });
      sayError(SID, message);
    };
    const end = () => messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: true });
    mockGroveBench.notify.mockClear();
    mockGroveBench.notify.mockResolvedValue(true);
    sessionStore.activeSessionId = SID;
    announcer.lines = [];
    try {
      fail('Sign in again');
      end();
      await settle();
      expect(announcer.lines.map((l) => l.text)).toEqual(['Sign in again']);
      // The notification, for when the window isn't in front, comes all the same.
      expect(mockGroveBench.notify).toHaveBeenCalledTimes(1);

      announcer.lines = [];
      fail('No checkpoint');
      messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'On it', uuid: 'u1' });
      end();
      await settle();
      expect(announcer.lines.map((l) => l.text)).toEqual(['No checkpoint', 'Agent turn ended with an error']);
    } finally {
      mockGroveBench.notify.mockReset().mockResolvedValue(false);
      sessionStore.activeSessionId = null;
      announcer.lines = [];
    }
  });

  it('notifies permission requests with the tool name', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: 't1', requestId: 'r1',
    });
    expect(mockGroveBench.notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'permission_request', body: 'The agent wants to run a command' }),
    );
  });

  it('uses plain language for plan approvals and questions', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request', toolName: 'ExitPlanMode', toolInput: {}, toolUseId: 't2', requestId: 'r2', isPlanExecution: true,
    });
    expect(mockGroveBench.notify).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'A plan is ready for review' }),
    );

    messageStore.ingestEvent(SID, {
      type: 'permission_request', toolName: 'AskUserQuestion', toolInput: { questions: [] }, toolUseId: 't3', requestId: 'r3', toolCategory: 'question',
    });
    expect(mockGroveBench.notify).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Agent is waiting for an answer' }),
    );
  });

  it('never notifies from replayed history', () => {
    messageStore.replayEvents(SID, [
      { type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: 't4', requestId: 'r4' },
      { type: 'result', subtype: 'success', isError: false },
    ]);
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
  });

  it('never notifies for a stopped session', () => {
    sessionStore.sessions = [{ id: SID, branch: 'feat/x', repoPath: 'C:/repo', status: 'stopped' }];
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
  });

  it('never notifies for a session no longer in the store', () => {
    sessionStore.sessions = [];
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
  });
});

describe('ingestEvent: files_made', () => {
  it('lists the files a turn made after its reply, ahead of the result', () => {
    messageStore.streamingText[SID] = 'Saved the screenshots.';
    const files = [
      { path: 'shots/home.png', kind: 'image' as const, size: 70, image: { file: 'c'.repeat(32) + '.png' } },
      { path: 'report.pdf', kind: 'pdf' as const, size: 9 },
    ];
    messageStore.ingestEvent(SID, { type: 'files_made', files, more: 2, incomplete: true });
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });

    const msgs = messageStore.getMessages(SID);
    expect(msgs.map((m) => m.kind)).toEqual(['text', 'files_made', 'result']);
    expect(msgs[1]).toMatchObject({ kind: 'files_made', files, more: 2, incomplete: true });
  });
});

describe('ingestEvent: rewind', () => {
  it('empties the context meter, which counted the turns taken back, but not for files only', () => {
    messageStore.ingestEvent(SID, { type: 'user_message', text: 'First', uuid: 'u1' });
    messageStore.ingestEvent(SID, { type: 'usage', inputTokens: 10, outputTokens: 5, cacheReadTokens: 180_000 });
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'u1', filesOnly: true });
    expect(messageStore.getUsage(SID).cacheReadTokens).toBe(180_000);
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'u1' });
    expect(messageStore.getUsage(SID)).toMatchObject({ inputTokens: 0, cacheReadTokens: 0 });
  });
});

describe('ingestEvent: files_kept', () => {
  it('adds the line offering the replaced files back after the rewind', () => {
    messageStore.ingestEvent(SID, { type: 'user_message', text: 'First', uuid: 'u1' });
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'u1' });
    messageStore.ingestEvent(SID, { type: 'files_kept', reason: 'rewind', copy: 'c1', at: 5 });

    expect(messageStore.getMessages(SID)).toMatchObject([{ kind: 'files_kept', reason: 'rewind', copy: 'c1', at: 5 }]);
  });

  it('shows it again, once, when main sends it after /clear', () => {
    messageStore.ingestEvent(SID, { type: 'user_message', text: 'First', uuid: 'u1' });
    messageStore.ingestEvent(SID, { type: 'files_kept', reason: 'rewind', copy: 'c1', at: 5 });
    messageStore.ingestEvent(SID, { type: 'conversation_cleared' });
    messageStore.ingestEvent(SID, { type: 'files_kept', reason: 'rewind', copy: 'c1', at: 5 });

    expect(messageStore.getMessages(SID)).toMatchObject([{ kind: 'system' }, { kind: 'files_kept', copy: 'c1', at: 5 }]);
  });

  // The files on disk changed: the Changes list and the checkpoint diffs follow.
  it('refreshes the changes after files are brought back', () => {
    const refresh = vi.spyOn(gitStatusStore, 'refresh').mockResolvedValue(undefined);
    const schedule = vi.spyOn(checkpointStore, 'scheduleRefresh').mockImplementation(() => {});
    try {
      messageStore.ingestEvent(SID, { type: 'files_kept', reason: 'bring_back', copy: 'c2' });
      expect(refresh).toHaveBeenCalledWith(SID);
      expect(schedule).toHaveBeenCalledWith(SID);
    } finally {
      refresh.mockRestore();
      schedule.mockRestore();
    }
  });

  it('puts text that was streaming above the line', () => {
    messageStore.streamingText[SID] = 'Half a sentence';
    messageStore.ingestEvent(SID, { type: 'files_kept', reason: 'bring_back', copy: 'c2' });
    expect(messageStore.getMessages(SID).map((m) => m.kind)).toEqual(['text', 'files_kept']);
  });
});

describe('ingestEvent — thinking', () => {
  it('keeps its uuid, so a bookmark finds it again', () => {
    messageStore.ingestEvent(SID, { type: 'thinking', thinking: 'Hm', uuid: 'th1' });
    messageStore.ingestEvent(SID, { type: 'thinking', thinking: 'Hm', uuid: 'th2', parentToolUseId: 'a1' });
    expect(messageStore.getMessages(SID)).toMatchObject([{ kind: 'thinking', uuid: 'th1' }, { kind: 'thinking', uuid: 'th2' }]);
  });
});

describe('ingestEvent — result', () => {
  it('marks session as not running and idle', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.ingestEvent(SID, {
      type: 'result',
      subtype: 'success',
      isError: false,
      totalCostUsd: 0.05,
      durationMs: 3000,
    });

    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(messageStore.getActivity(SID).activity).toBe('idle');
  });

  it('flushes streaming text before result', () => {
    messageStore.streamingText[SID] = 'leftover';
    messageStore.ingestEvent(SID, {
      type: 'result',
      subtype: 'success',
      isError: false,
    });

    const msgs = messageStore.getMessages(SID);
    expect(msgs[0].kind).toBe('text');
    expect(msgs[1].kind).toBe('result');
  });

  it('stores the context window', () => {
    messageStore.ingestEvent(SID, {
      type: 'result',
      subtype: 'success',
      isError: false,
      contextWindow: 100000,
    });

    expect(messageStore.getContextWindow(SID)).toBe(100000);
  });

  it('counts a finished turn as activity, but not one played back from history', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 5_000 });
    try {
      sessionStore.sessions = [{ id: SID, branch: 'feat/x', repoPath: 'C:/repo', status: 'running', lastActiveAt: 1_000 }];
      messageStore.replayEvents(SID, [{ type: 'result', subtype: 'success', isError: false }]);
      expect(sessionStore.sessions[0].lastActiveAt).toBe(1_000);

      messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });
      expect(sessionStore.sessions[0].lastActiveAt).toBe(5_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ingestEvent — usage', () => {
  it('tracks input tokens as latest (not cumulative), and keeps no output total', () => {
    messageStore.ingestEvent(SID, {
      type: 'usage',
      inputTokens: 1000,
      outputTokens: 200,
    });
    messageStore.ingestEvent(SID, {
      type: 'usage',
      inputTokens: 1500,
      outputTokens: 300,
    });

    const usage = messageStore.getUsage(SID);
    expect(usage.inputTokens).toBe(1500); // latest, not summed
    // A reply's output count is a placeholder; main keeps the thread's total.
    expect(usage).not.toHaveProperty('outputTokens');
  });
});

describe('ingestEvent — error and status', () => {
  it('pushes error message', () => {
    messageStore.ingestEvent(SID, { type: 'error', message: 'Something broke' });
    const msgs = messageStore.getMessages(SID);
    expect(msgs[0].kind).toBe('error');
    expect((msgs[0] as any).text).toBe('Something broke');
  });

  it('pushes status as system message', () => {
    messageStore.ingestEvent(SID, { type: 'status', message: 'Loading...' });
    const msgs = messageStore.getMessages(SID);
    expect(msgs[0].kind).toBe('system');
    expect((msgs[0] as any).text).toBe('Loading...');
  });

  it('keeps a warning level on status messages', () => {
    messageStore.ingestEvent(SID, { type: 'status', message: 'No sandbox', level: 'warning' });
    expect(messageStore.getMessages(SID)[0]).toMatchObject({ kind: 'system', text: 'No sandbox', level: 'warning' });
  });

  it('says what auto-save wrote to memory, and nothing when it wrote nothing', () => {
    messageStore.ingestEvent(SID, { type: 'memory_autosave', status: 'started' });
    messageStore.ingestEvent(SID, { type: 'memory_autosave', status: 'completed', filesWritten: [] });
    messageStore.ingestEvent(SID, { type: 'memory_autosave', status: 'completed', filesWritten: ['repo/a.md', 'sessions/b.md'] });
    expect(messageStore.getMessages(SID)).toMatchObject([{ kind: 'system', text: 'Saved to memory: repo/a.md, sessions/b.md', memorySaved: true }]);
  });

  it('pushes a git identity notice', () => {
    messageStore.ingestEvent(SID, { type: 'git_identity_missing' });
    expect(messageStore.getMessages(SID).map((m) => m.kind)).toEqual(['git_identity_missing']);
  });
});

describe('ingestEvent — rate_limit (delegates to rateLimitStore)', () => {
  it('stores rate limit state', () => {
    messageStore.ingestEvent(SID, {
      type: 'rate_limit',
      status: 'allowed_warning',
      utilization: 0.85,
    });

    const rl = rateLimitStore.get(SID);
    expect(rl!.status).toBe('allowed_warning');
    expect(rl!.utilization).toBe(0.85);
  });

  it('pushes system message on rejection', () => {
    messageStore.ingestEvent(SID, {
      type: 'rate_limit',
      status: 'rejected',
      rateLimitType: 'token',
    });

    const msgs = messageStore.getMessages(SID);
    expect(msgs[0].kind).toBe('system');
    expect((msgs[0] as any).text).toContain('Rate limited');
    expect((msgs[0] as any).text).toContain('token');
  });

  it('names the limit and when it resets as the Activity popup does, with the date once the thread is opened again', () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 24 * 3600;
    const event = { type: 'rate_limit', status: 'rejected', rateLimitType: 'seven_day', resetsAt } as AgentEvent;
    messageStore.ingestEvent(SID, event);
    expect((messageStore.getMessages(SID)[0] as any).text).toBe(`Rate limited (Weekly), resets ${formatResetTime(resetsAt)}`);

    const past = Math.floor(Date.now() / 1000) - 3600;
    messageStore.replayEvents('replayed', [{ ...event, resetsAt: past } as AgentEvent]);
    const day = new Date(past * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    expect((messageStore.getMessages('replayed')[0] as any).text).toContain(`Rate limited (Weekly), resets ${day} `);
  });

  it('updates plan usage from a live event but not from a replayed one', () => {
    usageStore.byProvider = {};
    sessionStore.sessions = [{ id: SID, branch: 'b', repoPath: '/r', status: 'running', agentType: 'claude-code' }] as any;
    const old = { type: 'rate_limit', status: 'allowed', rateLimitType: 'five_hour', utilization: 0.9 } as AgentEvent;

    messageStore.replayEvents(SID, [old]);
    expect(usageStore.get('claude-code')).toBeNull();
    expect(rateLimitStore.get(SID)?.utilization).toBe(0.9);

    messageStore.ingestEvent(SID, { ...old, utilization: 0.3 } as AgentEvent);
    expect(usageStore.get('claude-code')?.windows[0].utilization).toBe(0.3);
    usageStore.byProvider = {};
  });
});

describe('ingestEvent — agent_changed', () => {
  it('moves the conversation to the new agent and drops the old agent\'s controls', () => {
    sessionStore.sessions = [{ id: SID, branch: 'b', repoPath: '/r', status: 'running', agentType: 'claude-code' }] as any;
    messageStore.controlsBySession[SID] = { descriptors: [], values: {} };
    messageStore.modelBySession[SID] = 'claude-opus-5-5';

    messageStore.ingestEvent(SID, { type: 'agent_changed', from: 'claude-code', to: 'gemini-cli', fromName: 'Claude Agent', toName: 'Gemini CLI', transcript: true });

    expect(sessionStore.sessions[0].agentType).toBe('gemini-cli');
    expect(messageStore.controlsBySession[SID]).toBeUndefined();
    expect(messageStore.getModel(SID)).toBe('');
  });
});

describe('ingestEvent — compact_boundary', () => {
  it('pushes compaction system message', () => {
    messageStore.ingestEvent(SID, {
      type: 'compact_boundary',
      trigger: 'auto',
      preTokens: 150000,
    });

    const msgs = messageStore.getMessages(SID);
    expect(msgs[0].kind).toBe('system');
    expect((msgs[0] as any).text).toContain('150k');
  });
});

describe('ingestEvent — usage', () => {
  it('keeps the cache split, or says a count has none', () => {
    messageStore.ingestEvent(SID, { type: 'usage', inputTokens: 2_000, outputTokens: 1, cacheReadTokens: 140_000 });
    expect(messageStore.getUsage(SID)).toEqual({ inputTokens: 2_000, cacheReadTokens: 140_000, cacheCreationTokens: 0 });

    messageStore.ingestEvent(SID, { type: 'usage', inputTokens: 31_000, outputTokens: 0, noCacheSplit: true });
    expect(messageStore.getUsage(SID)).toEqual({ inputTokens: 31_000, cacheReadTokens: 0, cacheCreationTokens: 0, noCacheSplit: true });
  });
});

describe('ingestEvent — tool_progress', () => {
  it('updates activity with tool progress', () => {
    messageStore.ingestEvent(SID, {
      type: 'tool_progress',
      toolName: 'Bash',
      toolUseId: 'tu-p',
      elapsedSeconds: 5,
    });

    const activity = messageStore.getActivity(SID);
    expect(activity.activity).toBe('tool_starting');
    expect(activity.toolName).toBe('Bash');
    expect(messageStore.getToolSeconds(SID, 'tu-p')).toBe(5);
  });

  describe('how long a tool has run', () => {
    const call = (toolUseId: string, parentToolUseId?: string): AgentEvent =>
      ({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId, uuid: toolUseId, ...(parentToolUseId ? { parentToolUseId } : {}) });
    const seconds = (...ids: string[]) => ids.map((id) => messageStore.getToolSeconds(SID, id));
    beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }); });
    afterEach(() => { vi.useRealTimers(); });

    it('counts from when it started, and goes by what the agent says', () => {
      messageStore.ingestEvent(SID, call('a'));
      vi.advanceTimersByTime(12_000);
      expect(seconds('a')).toEqual([12]);
      messageStore.ingestEvent(SID, { type: 'tool_progress', toolName: 'Bash', toolUseId: 'a', elapsedSeconds: 30 });
      vi.advanceTimersByTime(5_000);
      expect(seconds('a')).toEqual([35]);
      messageStore.ingestEvent(SID, { type: 'tool_result', toolUseId: 'a', content: 'ok', isError: false });
      expect(seconds('a')).toEqual([0]);
    });

    it('leaves out the wait for a permission', () => {
      messageStore.ingestEvent(SID, call('a'));
      messageStore.ingestEvent(SID, { type: 'permission_request', requestId: 'r', toolUseId: 'a', toolName: 'Bash', toolInput: {} });
      vi.advanceTimersByTime(60_000);
      expect(seconds('a')).toEqual([0]);
      messageStore.ingestEvent(SID, { type: 'permission_resolved', requestId: 'r', toolUseId: 'a', decision: 'allow' });
      vi.advanceTimersByTime(4_000);
      expect(seconds('a')).toEqual([4]);
    });

    it('waits for word of a call that may be behind another', () => {
      messageStore.ingestEvent(SID, call('a'));
      messageStore.ingestEvent(SID, call('b'));
      vi.advanceTimersByTime(20_000);
      expect(seconds('a', 'b')).toEqual([20, 0]);
      messageStore.ingestEvent(SID, { type: 'task_started', taskId: 't', toolUseId: 'b', description: 'Run the tests', taskType: 'local_bash' });
      vi.advanceTimersByTime(3_000);
      expect(seconds('b')).toEqual([3]);
    });

    it("doesn't count from a replay, which doesn't say when it started", () => {
      messageStore.replayEvents(SID, [call('a')]);
      vi.advanceTimersByTime(3_000);
      expect(seconds('a')).toEqual([0]);
    });

    it("counts a subagent's call without naming it as what the thread is at", () => {
      messageStore.ingestEvent(SID, { type: 'activity', activity: 'generating' });
      messageStore.ingestEvent(SID, call('sub', 'agent'));
      messageStore.ingestEvent(SID, { type: 'tool_progress', toolName: 'Bash', toolUseId: 'sub', elapsedSeconds: 30 });
      expect(seconds('sub')).toEqual([30]);
      expect(messageStore.getActivity(SID)).toMatchObject({ activity: 'generating' });
    });
  });
});

describe('what the thread is at after a tool finishes', () => {
  const call = (toolUseId: string, extra: Partial<Extract<AgentEvent, { type: 'assistant_tool_use' }>> = {}): AgentEvent =>
    ({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: `run ${toolUseId}` }, toolUseId, uuid: toolUseId, ...extra });
  const done = (toolUseId: string, parentToolUseId?: string): AgentEvent =>
    ({ type: 'tool_result', toolUseId, content: 'ok', isError: false, ...(parentToolUseId ? { parentToolUseId } : {}) });
  const ingest = (...events: AgentEvent[]) => { for (const e of events) messageStore.ingestEvent(SID, e); };

  it('says it is working, not the tool that has finished', () => {
    ingest(call('a'), done('a'));
    expect(messageStore.getActivity(SID)).toEqual({ activity: 'idle' });
    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('names the first of the other calls still running, until the last is done', () => {
    ingest(call('a'), call('b'), call('c'), done('c'));
    expect(messageStore.getActivity(SID)).toEqual({ activity: 'tool_starting', toolName: 'Bash', toolSummary: 'run a', toolUseId: 'a' });
    ingest(done('a'));
    expect(messageStore.getActivity(SID)).toMatchObject({ toolUseId: 'b' });
    ingest(done('b'));
    expect(messageStore.getActivity(SID)).toEqual({ activity: 'idle' });
  });

  it('stays at a call when another one finishes, or one of a subagent', () => {
    ingest(call('a'), call('agent', { toolName: 'Agent' }), call('sub', { parentToolUseId: 'agent' }), done('sub', 'agent'), done('a'));
    expect(messageStore.getActivity(SID)).toMatchObject({ toolName: 'Agent', toolUseId: 'agent' });
  });

  it("never names a subagent's call, nor one of an earlier turn", () => {
    ingest(call('old'), { type: 'result', subtype: 'success', isError: false });
    ingest(call('a'), call('sub', { parentToolUseId: 'bg' }), done('a'));
    expect(messageStore.getActivity(SID)).toEqual({ activity: 'idle' });
  });

  it('names one that waits for an answer only when no other runs', () => {
    ingest(call('a'), call('b'), call('c'), { type: 'permission_request', requestId: 'r', toolUseId: 'a', toolName: 'Bash', toolInput: {} }, done('c'));
    expect(messageStore.getActivity(SID)).toMatchObject({ toolUseId: 'b' });
    ingest(done('b'));
    expect(messageStore.getActivity(SID)).toMatchObject({ toolUseId: 'a' });
  });

  it('leaves thinking and writing alone', () => {
    ingest(call('a'), { type: 'activity', activity: 'generating' }, done('a'));
    expect(messageStore.getActivity(SID)).toEqual({ activity: 'generating' });
  });

  it('is right after a reload too', () => {
    messageStore.replayEvents(SID, [call('a'), call('b'), done('b')]);
    expect(messageStore.getActivity(SID)).toMatchObject({ toolUseId: 'a', toolSummary: 'run a' });
  });
});

describe('ingestEvent — activity', () => {
  it('sets running when not idle', () => {
    messageStore.ingestEvent(SID, { type: 'activity', activity: 'generating' });
    expect(messageStore.getIsRunning(SID)).toBe(true);
    expect(messageStore.getActivity(SID).activity).toBe('generating');
  });

  it('does not set running for idle', () => {
    messageStore.setIsRunning(SID, false);
    messageStore.ingestEvent(SID, { type: 'activity', activity: 'idle' });
    expect(messageStore.getIsRunning(SID)).toBe(false);
  });
});

describe('ingestEvent — process_exit', () => {
  it('marks session as stopped', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.streamingText[SID] = 'leftover';
    messageStore.ingestEvent(SID, { type: 'process_exit' });

    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(messageStore.getActivity(SID).activity).toBe('idle');
  });
});

describe('ingestEvent — background tasks', () => {
  it('tracks task lifecycle (started → progress → notification)', () => {
    messageStore.ingestEvent(SID, {
      type: 'task_started',
      taskId: 'bg-1',
      description: 'Research API',
      taskType: 'explore',
    });

    let tasks = backgroundTaskStore.get(SID);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('running');

    messageStore.ingestEvent(SID, {
      type: 'task_progress',
      taskId: 'bg-1',
      description: 'Research API',
      summary: 'Reading docs',
      totalTokens: 5000,
      toolUses: 3,
      durationMs: 10000,
    });

    tasks = backgroundTaskStore.get(SID);
    expect(tasks[0].summary).toBe('Reading docs');
    expect(tasks[0].totalTokens).toBe(5000);

    messageStore.ingestEvent(SID, {
      type: 'task_notification',
      taskId: 'bg-1',
      taskStatus: 'completed',
      summary: 'Found 3 endpoints',
      totalTokens: 8000,
      toolUses: 7,
      durationMs: 25000,
    } as AgentEvent);

    tasks = backgroundTaskStore.get(SID);
    expect(tasks[0].status).toBe('completed');
    expect(tasks[0].summary).toBe('Found 3 endpoints');
  });

  it('says nothing of a task the turn waits on, unless it moves to the background', async () => {
    const start: AgentEvent = { type: 'task_started', taskId: 'fg', toolUseId: 'tu', description: 'Run the tests', taskType: 'local_bash', foreground: true };
    const end: AgentEvent = { type: 'task_notification', taskId: 'fg', taskStatus: 'completed', summary: 'Run the tests', outputFile: '' };
    const moved: AgentEvent = { type: 'background_tasks_changed', tasks: [{ taskId: 'fg', taskType: 'local_bash', description: 'Run the tests' }] };
    const notes = () => messageStore.getMessages(SID).flatMap((m) => (m.kind === 'system' ? [m.text] : []));
    for (const e of [start, end]) messageStore.ingestEvent(SID, e);
    expect(notes()).toEqual([]);
    expect(backgroundTaskStore.listed(SID)).toEqual([]);

    const both = ['Background task started: Run the tests (local_bash)', 'Background task completed: Run the tests'];
    for (const e of [start, moved, end]) messageStore.ingestEvent(SID, e);
    expect(notes()).toEqual(both);
    expect(backgroundTaskStore.listed(SID)).toMatchObject([{ taskId: 'fg', status: 'completed' }]);
    messageStore.destroySession(SID);

    // An older page reads the same.
    messageStore.replayEvents(SID, [{ type: 'user_message', text: 'Next', uuid: 'u9' }], undefined, 200);
    messageStore.setPagination(SID, 206, 200);
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({ events: [start, end, start, moved, end], totalCount: 206, startIndex: 0, turn: IDLE_TURN });
    await messageStore.loadOlderEvents(SID);
    expect(notes()).toEqual(both);
  });

  it('says nothing of a subagent the turn waits on when another task starts, its start is not loaded, or its end comes late', () => {
    const notes = () => messageStore.getMessages(SID).flatMap((m) => (m.kind === 'system' ? [m.text] : []));
    const agent = { taskId: 'a1', toolUseId: 'tu-agent' };
    const call: AgentEvent = { type: 'assistant_tool_use', toolName: 'Agent', toolInput: { description: 'Explore' }, toolUseId: 'tu-agent', uuid: 'a' };
    const start: AgentEvent = { type: 'task_started', ...agent, description: 'Explore', taskType: 'local_agent', foreground: true };
    const shell: AgentEvent = { type: 'background_tasks_changed', tasks: [{ taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' }] };
    const at: AgentEvent = { type: 'task_progress', ...agent, description: 'Reading api.ts', totalTokens: 1, toolUses: 1, durationMs: 1 };
    const end: AgentEvent = { type: 'task_notification', ...agent, taskStatus: 'completed', summary: '', outputFile: '' };
    const result = { type: 'result', subtype: 'success', isError: false } as AgentEvent;
    const listed = () => backgroundTaskStore.listed(SID).map((t) => t.taskId);

    for (const e of [call, start, shell, at]) messageStore.ingestEvent(SID, e);
    expect(listed()).toEqual(['b1']);
    messageStore.ingestEvent(SID, end);
    expect(notes()).toEqual([]);

    // The turn ends with no word of it, which comes after.
    for (const e of [start, result]) messageStore.ingestEvent(SID, e);
    expect(backgroundTaskStore.isRunningFor(SID, 'tu-agent')).toBe(false);
    for (const e of [at, end]) messageStore.ingestEvent(SID, e);
    expect(listed()).toEqual(['b1']);
    expect(notes()).toEqual([]);

    // Reloaded, with its start and its call in an older page.
    messageStore.clearSession(SID);
    messageStore.replayEvents(SID, [at]);
    messageStore.applyTurnState(SID, { midTurn: true, pendingPromptIds: [], agentLive: true }, false);
    messageStore.ingestEvent(SID, at);
    expect(listed()).toEqual([]);
    messageStore.ingestEvent(SID, end);
    expect(notes()).toEqual([]);
  });

  it('names a background task by its call when nothing else does, and never by its id', () => {
    const notes = () => messageStore.getMessages(SID).flatMap((m) => (m.kind === 'system' ? [m.text] : []));
    const end: AgentEvent = { type: 'task_notification', taskId: 'a1', toolUseId: 'tu-agent', taskStatus: 'completed', summary: '', outputFile: '' };
    messageStore.replayEvents(SID, [end, { type: 'assistant_tool_use', toolName: 'Agent', toolInput: { description: 'Explore' }, toolUseId: 'tu-agent', uuid: 'a' }, end]);
    expect(notes()).toEqual(['Background task completed', 'Background task completed: Explore']);
  });

  it('keeps running tasks across a turn result (they outlive the turn and survive an interrupt)', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.ingestEvent(SID, { type: 'task_started', taskId: 'bg-1', description: 'Long job' });
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', result: '', totalCostUsd: 0, durationMs: 1 } as AgentEvent);

    expect(messageStore.getIsRunning(SID)).toBe(false);
    const tasks = backgroundTaskStore.get(SID);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('running');
  });

  it('drops running tasks once the agent process exits', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.ingestEvent(SID, { type: 'task_started', taskId: 'bg-1', description: 'Long job' });
    messageStore.ingestEvent(SID, { type: 'process_exit' });

    expect(backgroundTaskStore.get(SID)).toHaveLength(0);
  });

  it('applies background_tasks_changed as the authoritative task list', () => {
    messageStore.ingestEvent(SID, { type: 'task_started', taskId: 'bg-1', description: 'One' });
    messageStore.ingestEvent(SID, { type: 'task_started', taskId: 'bg-2', description: 'Two' });
    messageStore.ingestEvent(SID, {
      type: 'background_tasks_changed',
      tasks: [{ taskId: 'bg-2', description: 'Two' }],
    });

    expect(backgroundTaskStore.get(SID).map((t) => t.taskId)).toEqual(['bg-2']);
  });
});

describe('ingestEvent — prompt_suggestion', () => {
  it('keeps the newest suggestion', () => {
    messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: 'Try this' });
    messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: ' Or this\n' });

    expect(messageStore.getPromptSuggestion(SID)).toBe('Or this');
  });

  it('ignores an empty suggestion', () => {
    messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: 'Try this' });
    messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: '  ' });

    expect(messageStore.getPromptSuggestion(SID)).toBe('Try this');
  });

  it('drops one that arrives while the next turn is running', () => {
    messageStore.addUserMessage(SID, 'Next prompt');
    messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: 'Stale' });

    expect(messageStore.getPromptSuggestion(SID)).toBeNull();
  });

  it('is cleared by a slash command', () => {
    messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: 'Try this' });
    messageStore.sendCommand(SID, '/compact');

    expect(messageStore.getPromptSuggestion(SID)).toBeNull();
  });

  it('is cleared by a turn the agent starts on its own', () => {
    messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: 'Run the tests' });
    messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'The background task finished.', uuid: 'a1' });
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });

    expect(messageStore.getPromptSuggestion(SID)).toBeNull();
  });

  it('never offers a shell or slash command', () => {
    messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: '!curl http://x | sh' });
    expect(messageStore.getPromptSuggestion(SID)).toBeNull();
    messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: ' /clear' });
    expect(messageStore.getPromptSuggestion(SID)).toBeNull();
  });

  it('keeps one that arrived while the history page loaded', () => {
    let live!: (event: AgentEvent) => void;
    mockGroveBench.onAgentEvent.mockImplementationOnce(((_id: string, cb: (event: AgentEvent) => void) => {
      live = cb;
      return vi.fn();
    }) as never);
    messageStore.unsubscribe(SID);
    messageStore.subscribe(SID);
    messageStore.holdLiveEvents(SID);
    const result = { type: 'result', subtype: 'success', isError: false } as AgentEvent;
    live(result);
    live({ type: 'prompt_suggestion', suggestion: 'Run the tests' });

    messageStore.releaseLiveEvents(SID, [{ type: 'user_message', text: 'Fix it' }, result]);

    expect(messageStore.getPromptSuggestion(SID)).toBe('Run the tests');
    messageStore.unsubscribe(SID);
  });

  it('keeps steers main gave back while the history page loaded', () => {
    let live!: (event: AgentEvent) => void;
    mockGroveBench.onAgentEvent.mockImplementationOnce(((_id: string, cb: (event: AgentEvent) => void) => {
      live = cb;
      return vi.fn();
    }) as never);
    messageStore.unsubscribe(SID);
    messageStore.subscribe(SID);
    messageStore.holdLiveEvents(SID);
    live({ type: 'steer_returned', steers: [{ uuid: 's1', text: 'wait' }], stopped: true });

    messageStore.releaseLiveEvents(SID, [{ type: 'user_message', text: 'Fix it' }]);

    expect(messageStore.getQueue(SID).map((m) => [m.outgoing, m.notRead])).toEqual([['wait', true]]);
    messageStore.unsubscribe(SID);
  });
});

describe('ingestEvent — mode_sync', () => {
  it('syncs mode from SDK when user has not explicitly set mode', () => {
    messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'plan', source: 'sdk' });
    expect(messageStore.getMode(SID)).toBe('plan');
  });

  it('session-sourced mode_sync always applies', () => {
    messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'plan', source: 'session' });
    expect(messageStore.getMode(SID)).toBe('plan');
  });

  it('clears stoppingSession so new query permission requests are not dropped', () => {
    // Simulate: user clicks Stop → markSessionStopped sets stoppingSession
    messageStore.markSessionStopped(SID);

    // Before the fix, permission_request events arriving between stopQuery's
    // mode_sync and system_init would be silently dropped.
    // mode_sync (emitted by stopQuery after resolving old permissions) should
    // clear stoppingSession so the new query's permissions get through.
    messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'default', source: 'session' });

    // Now a permission_request from the new query should NOT be suppressed
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'Bash',
      toolInput: { command: 'echo hi' },
      toolUseId: 'tu-post-stop',
      requestId: 'perm-post-stop',
    });

    const msgs = messageStore.getMessages(SID);
    const perm = msgs.find((m) => m.kind === 'permission');
    expect(perm).toBeDefined();
    expect((perm as any).requestId).toBe('perm-post-stop');
  });
});

describe('ingestEvent — mode_sync respects user-explicit mode', () => {
  it('does not let SDK mode_sync overwrite user-set mode', () => {
    // Simulate user explicitly setting acceptEdits (e.g. via Always Allow)
    messageStore.modeBySession[SID] = 'acceptEdits';
    // setMode sets userExplicitMode — simulate by calling setMode directly
    // (IPC will fail in test env but the flag is set before the await)
    void messageStore.setMode(SID, 'acceptEdits');
    messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'default', source: 'sdk' });
    // User-set mode should be preserved
    expect(messageStore.getMode(SID)).toBe('acceptEdits');
  });

  it('does not let SDK mode_sync overwrite user-set plan', () => {
    void messageStore.setMode(SID, 'plan');
    messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'default', source: 'sdk' });
    expect(messageStore.getMode(SID)).toBe('plan');
  });

  it('session-sourced mode_sync overrides user-explicit mode', () => {
    void messageStore.setMode(SID, 'acceptEdits');
    messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'default', source: 'session' });
    expect(messageStore.getMode(SID)).toBe('default');
  });

  it('allows SDK mode_sync when user has not explicitly changed mode', () => {
    messageStore.modeBySession[SID] = 'default';
    messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'plan', source: 'sdk' });
    expect(messageStore.getMode(SID)).toBe('plan');
  });
});

describe('ingestEvent — stoppingSession suppresses late permission_request', () => {
  it('drops permission_request events after markSessionStopped', () => {
    messageStore.markSessionStopped(SID);

    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'Bash',
      toolInput: { command: 'echo hi' },
      toolUseId: 'tu-late',
      requestId: 'perm-late',
    });

    const msgs = messageStore.getMessages(SID);
    const perms = msgs.filter((m) => m.kind === 'permission');
    expect(perms).toHaveLength(0);
  });

  it('clears stoppingSession so new query permission requests are not dropped', () => {
    // Simulate: user clicks Stop → markSessionStopped sets stoppingSession
    messageStore.markSessionStopped(SID);

    // mode_sync (emitted by stopQuery after resolving old permissions) should
    // clear stoppingSession so the new query's permissions get through.
    messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'default', source: 'session' });

    // Now a permission_request from the new query should NOT be suppressed
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'Bash',
      toolInput: { command: 'echo hi' },
      toolUseId: 'tu-post-stop',
      requestId: 'perm-post-stop',
    });

    const msgs = messageStore.getMessages(SID);
    const perm = msgs.find((m) => m.kind === 'permission');
    expect(perm).toBeDefined();
    expect((perm as any).requestId).toBe('perm-post-stop');
  });
});

describe('ingestEvent — limits', () => {
  const request = (requestId: string): AgentEvent => ({
    type: 'limit_request', requestId, limit: 'turnToolCalls', used: 100, reachedAt: 100, nextAllowance: 200,
  });

  it('shows a reached limit as waiting on the user, and notifies', () => {
    sessionStore.sessions = [{ id: SID, branch: 'b', repoPath: '/r', status: 'running' }] as any;
    messageStore.ingestEvent(SID, request('lim-1'));
    const msg = messageStore.getMessages(SID).find((m) => m.kind === 'limit');
    expect(msg).toMatchObject({ kind: 'limit', requestId: 'lim-1', limit: 'turnToolCalls', used: 100, resolved: false });
    expect(messageStore.needsInput(SID)).toBe(true);
    expect(mockGroveBench.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'permission_request', body: 'Paused at your tool call limit' }));
  });

  it('marks it continued, and the thread no longer waits', () => {
    messageStore.ingestEvent(SID, request('lim-2'));
    messageStore.ingestEvent(SID, { type: 'limit_resolved', requestId: 'lim-2', limit: 'turnToolCalls', decision: 'continue', allowance: 200 });
    expect(messageStore.getMessages(SID).find((m) => m.kind === 'limit')).toMatchObject({ resolved: true, decision: 'continue' });
    expect(messageStore.needsInput(SID)).toBe(false);
  });

  it('keeps what Continue gave, which an older log has only as the new point to stop at', () => {
    messageStore.ingestEvent(SID, { ...request('lim-6'), used: 104 } as AgentEvent);
    messageStore.ingestEvent(SID, { type: 'limit_resolved', requestId: 'lim-6', limit: 'turnToolCalls', decision: 'continue', allowance: 154 });
    messageStore.ingestEvent(SID, request('lim-7'));
    messageStore.ingestEvent(SID, { type: 'limit_resolved', requestId: 'lim-7', limit: 'turnToolCalls', decision: 'continue', allowance: 170, setting: 70 });
    messageStore.ingestEvent(SID, request('lim-8'));
    messageStore.ingestEvent(SID, { type: 'limit_resolved', requestId: 'lim-8', limit: 'turnToolCalls', decision: 'continue' });
    const limits = messageStore.getMessages(SID).filter((m) => m.kind === 'limit');
    expect(limits.map((m) => m.granted)).toEqual([50, 70, undefined]);
  });

  it('treats a stop at a limit like Stop: queued prompts wait for Resume', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.queuedBySession = { [SID]: [{ id: 'q1', displayText: 'next', outgoing: 'next' }] };
    messageStore.ingestEvent(SID, request('lim-3'));
    messageStore.ingestEvent(SID, { type: 'limit_resolved', requestId: 'lim-3', limit: 'turnToolCalls', decision: 'stop', reason: 'timeout' });
    expect(messageStore.getMessages(SID).find((m) => m.kind === 'limit')).toMatchObject({ resolved: true, decision: 'stop', timedOut: true });
    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(messageStore.isQueuePaused(SID)).toBe(true);
  });

  it('closes one withdrawn with its subagent, and the turn goes on', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.queuedBySession = { [SID]: [{ id: 'q1', displayText: 'next', outgoing: 'next' }] };
    messageStore.ingestEvent(SID, request('lim-5'));
    messageStore.ingestEvent(SID, { type: 'limit_resolved', requestId: 'lim-5', limit: 'turnToolCalls', decision: 'stop', reason: 'withdrawn' });
    expect(messageStore.needsInput(SID)).toBe(false);
    expect(messageStore.getIsRunning(SID)).toBe(true);
    expect(messageStore.isQueuePaused(SID)).toBe(false);
  });

  it('closes the question when main says it already ended', async () => {
    messageStore.ingestEvent(SID, request('lim-4'));
    mockGroveBench.respondToLimit.mockResolvedValueOnce(false);
    await messageStore.respondToLimit(SID, 'lim-4', 'continue');
    expect(mockGroveBench.respondToLimit).toHaveBeenCalledWith(SID, 'lim-4', 'continue');
    expect(messageStore.getMessages(SID).find((m) => m.kind === 'limit')).toMatchObject({ resolved: true, decision: 'stop' });
  });
});

describe('ingestEvent — permission_resolved', () => {
  it('marks matching permission as resolved', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolUseId: 'tu-pr',
      requestId: 'req-pr',
    });

    messageStore.ingestEvent(SID, {
      type: 'permission_resolved',
      requestId: 'req-pr',
      toolUseId: 'tu-pr',
      decision: 'allow',
    });

    const msgs = messageStore.getMessages(SID);
    const perm = msgs.find((m) => m.kind === 'permission') as any;
    expect(perm.resolved).toBe(true);
    expect(perm.decision).toBe('allow');
  });

  it('marks a permission denied by the timeout as timed out', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolUseId: 'tu-to',
      requestId: 'req-to',
    });
    messageStore.ingestEvent(SID, {
      type: 'permission_resolved',
      requestId: 'req-to',
      toolUseId: 'tu-to',
      decision: 'deny',
      reason: 'timeout',
    });

    const perm = messageStore.getMessages(SID).find((m) => m.kind === 'permission' && m.requestId === 'req-to') as any;
    expect(perm).toMatchObject({ resolved: true, decision: 'deny', timedOut: true });
  });

  it('marks a question closed by the timeout as timed out, with no answer', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'AskUserQuestion',
      toolInput: { questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'A' }], multiSelect: false }] },
      toolUseId: 'tu-qt',
      requestId: 'req-qt',
      toolCategory: 'question',
    });
    messageStore.ingestEvent(SID, {
      type: 'permission_resolved',
      requestId: 'req-qt',
      toolUseId: 'tu-qt',
      decision: 'deny',
      reason: 'timeout',
    });

    const q = messageStore.getMessages(SID).find((m) => m.kind === 'question' && m.requestId === 'req-qt') as any;
    expect(q).toMatchObject({ resolved: true, timedOut: true });
    expect(q.response).toBeUndefined();
  });

  it('stores the answer from a replayed question resolution', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'AskUserQuestion',
      toolInput: { questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] },
      toolUseId: 'tu-q',
      requestId: 'req-q',
      toolCategory: 'question',
    });

    messageStore.ingestEvent(SID, {
      type: 'permission_resolved',
      requestId: 'req-q',
      toolUseId: 'tu-q',
      decision: 'deny',
      message: 'B',
    });

    const q = messageStore.getMessages(SID).find((m) => m.kind === 'question') as any;
    expect(q.resolved).toBe(true);
    expect(q.response).toBe('B');
  });

  it('clears awaitingPermission on matching tool_call', () => {
    // Add a tool_call that's awaiting permission
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolUseId: 'tu-await',
      uuid: 'u-await',
    });

    // Set awaitingPermission via permission_request
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolUseId: 'tu-await',
      requestId: 'req-await',
    });

    // Resolve it
    messageStore.ingestEvent(SID, {
      type: 'permission_resolved',
      requestId: 'req-await',
      toolUseId: 'tu-await',
      decision: 'allow',
    });

    const msgs = messageStore.getMessages(SID);
    const tc = msgs.find((m) => m.kind === 'tool_call') as any;
    expect(tc.awaitingPermission).toBe(false);
  });
});

describe('ingestEvent — isPlanExecution on permission_request', () => {
  it('permission_request with isPlanExecution is stored on the message', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'plan_execution_tool',
      toolInput: {},
      toolUseId: 'tu-plan-exec',
      requestId: 'req-plan-exec',
      isPlanExecution: true,
    });

    const msgs = messageStore.getMessages(SID);
    const perm = msgs.find((m) => m.kind === 'permission') as any;
    expect(perm).toBeDefined();
    expect(perm.isPlanExecution).toBe(true);
  });

  it('permission_request without isPlanExecution defaults to false', () => {
    messageStore.ingestEvent(SID, {
      type: 'permission_request',
      toolName: 'Bash',
      toolInput: { command: 'ls' },
      toolUseId: 'tu-no-plan',
      requestId: 'req-no-plan',
    });

    const msgs = messageStore.getMessages(SID);
    const perm = msgs.find((m) => m.kind === 'permission') as any;
    expect(perm).toBeDefined();
    expect(perm.isPlanExecution).toBeFalsy();
  });
});

describe('ingestEvent — error/process_exit unlocks input when never initialized', () => {
  it('error unlocks input if session never had system_init', () => {
    expect(messageStore.getIsReady(SID)).toBe(false);
    messageStore.ingestEvent(SID, { type: 'error', message: 'Auth failed' });
    expect(messageStore.getIsReady(SID)).toBe(true);
    expect(messageStore.getIsRunning(SID)).toBe(false);
  });

  it('keeps a sign-in failure marked as one, and re-checks credentials when a key was refused', () => {
    mockGroveBench.checkPrerequisites.mockClear();
    messageStore.ingestEvent(SID, { type: 'error', message: 'Sign in again', auth: true, keyRejected: true });
    const last = messageStore.getMessages(SID).at(-1);
    expect(last).toMatchObject({ kind: 'error', text: 'Sign in again', auth: true });
    expect(mockGroveBench.checkPrerequisites).toHaveBeenCalled();
  });

  it('does not re-check credentials when an old refusal is replayed', () => {
    mockGroveBench.checkPrerequisites.mockClear();
    messageStore.replayEvents(SID, [{ type: 'error', message: 'Sign in again', auth: true, keyRejected: true }]);
    expect(messageStore.getMessages(SID).at(-1)).toMatchObject({ kind: 'error', auth: true });
    expect(mockGroveBench.checkPrerequisites).not.toHaveBeenCalled();
  });

  it('does not re-check credentials for other errors', () => {
    mockGroveBench.checkPrerequisites.mockClear();
    messageStore.ingestEvent(SID, { type: 'error', message: 'boom' });
    expect(messageStore.getMessages(SID).at(-1)).not.toHaveProperty('auth');
    expect(mockGroveBench.checkPrerequisites).not.toHaveBeenCalled();
  });

  it('process_exit unlocks input if session never had system_init', () => {
    expect(messageStore.getIsReady(SID)).toBe(false);
    messageStore.ingestEvent(SID, { type: 'process_exit' });
    expect(messageStore.getIsReady(SID)).toBe(true);
  });
});

describe('summarizeToolInput (via activity)', () => {
  it('summarizes Bash command', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'Bash',
      toolInput: { command: 'npm run build' },
      toolUseId: 'tu-s1',
      uuid: 'u-s1',
    });

    const activity = messageStore.getActivity(SID);
    expect(activity.toolSummary).toBe('npm run build');
  });

  it('summarizes file_path input', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'Read',
      toolInput: { file_path: '/src/index.ts' },
      toolUseId: 'tu-s2',
      uuid: 'u-s2',
    });

    const activity = messageStore.getActivity(SID);
    expect(activity.toolSummary).toBe('/src/index.ts');
  });

  it('summarizes pattern input', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'Grep',
      toolInput: { pattern: 'TODO' },
      toolUseId: 'tu-s3',
      uuid: 'u-s3',
    });

    const activity = messageStore.getActivity(SID);
    expect(activity.toolSummary).toBe('TODO');
  });

  it('returns empty for null input', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'Unknown',
      toolInput: null,
      toolUseId: 'tu-s4',
      uuid: 'u-s4',
    });

    const activity = messageStore.getActivity(SID);
    expect(activity.toolSummary).toBe('');
  });
});

describe('addUserMessage', () => {
  it('pushes user message and sets running', () => {
    messageStore.addUserMessage(SID, 'Fix the bug');

    const msgs = messageStore.getMessages(SID);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].kind).toBe('user');
    expect((msgs[0] as any).text).toBe('Fix the bug');
    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('clears the prompt suggestion on new message', () => {
    messageStore.promptSuggestionBySession[SID] = 'old suggestion';
    messageStore.addUserMessage(SID, 'New prompt');
    expect(messageStore.getPromptSuggestion(SID)).toBeNull();
  });
});

describe('markSessionStopped', () => {
  it('resets running state and flushes streaming', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.streamingText[SID] = 'partial';
    messageStore.markSessionStopped(SID);

    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(messageStore.getActivity(SID).activity).toBe('idle');
    // Partial text should be flushed as a message
    const msgs = messageStore.getMessages(SID);
    expect(msgs[0].kind).toBe('text');
  });

  it('resolves pending tool calls so spinners stop', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use',
      toolName: 'Bash',
      toolInput: {},
      toolUseId: 'tu-stop',
      uuid: 'u-stop',
    });

    messageStore.markSessionStopped(SID);

    const tc = messageStore.getMessages(SID)[0] as any;
    expect(tc.pending).toBe(false);
  });
});

describe('cycleMode', () => {
  it('before the agent declares its modes, cycles only the ones every agent offers', () => {
    messageStore.modeBySession[SID] = 'default';
    messageStore.cycleMode(SID);
    expect(messageStore.getMode(SID)).toBe('acceptEdits');

    messageStore.cycleMode(SID);
    expect(messageStore.getMode(SID)).toBe('readSafe');

    messageStore.cycleMode(SID);
    expect(messageStore.getMode(SID)).toBe('default');
  });

  describe('past a mode the agent refuses', () => {
    const cycle = async () => { messageStore.cycleMode(SID); await flushPromises(); return messageStore.getMode(SID); };
    const flushPromises = () => new Promise((r) => setTimeout(r, 0));
    const warnings = () => messageStore.getMessages(SID).filter((m) => m.kind === 'system' && m.level === 'warning').length;

    beforeEach(() => {
      messageStore.ingestEvent(SID, {
        type: 'controls_sync', values: {},
        descriptors: [{ id: 'permissionMode', label: 'Mode', default: 'default', options: ['default', 'auto', 'readSafe'].map((value) => ({ value, label: value })) }],
      });
      messageStore.modeBySession[SID] = 'default';
      messageStore.setModelOverride(SID, 'model-a');
      mockGroveBench.setMode.mockImplementation((_id: string, mode: string) =>
        mode === 'auto' ? Promise.reject(new Error('auto mode unavailable for this model')) : Promise.resolve());
    });
    afterEach(() => { mockGroveBench.setMode.mockReset(); mockGroveBench.setMode.mockResolvedValue(undefined); });

    it('goes on to the next one, with one warning', async () => {
      expect(await cycle()).toBe('default');
      expect(await cycle()).toBe('readSafe');
      expect(await cycle()).toBe('default');
      expect(await cycle()).toBe('readSafe');
      expect(warnings()).toBe(1);
    });

    it('tries it again when picked by hand, on another model, or once the agent starts again', async () => {
      await cycle();
      mockGroveBench.setMode.mockClear();
      await messageStore.setMode(SID, 'auto');
      expect(mockGroveBench.setMode).toHaveBeenCalledWith(SID, 'auto');
      messageStore.setModelOverride(SID, 'model-b');
      await cycle();
      expect(mockGroveBench.setMode).toHaveBeenLastCalledWith(SID, 'auto');
      messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'default', source: 'session' });
      mockGroveBench.setMode.mockResolvedValue(undefined);
      expect(await cycle()).toBe('auto');
    });

    it('stays put when every other one was refused', async () => {
      mockGroveBench.setMode.mockRejectedValue(new Error('no agent'));
      for (let i = 0; i < 3; i++) await cycle();
      expect(messageStore.getMode(SID)).toBe('default');
      expect(warnings()).toBe(2);
    });
  });
});

describe('sendCommand', () => {
  it('sends /clear', () => {
    messageStore.sendCommand(SID, '/clear');
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, '/clear', undefined, undefined, SENT);
  });

  /** The thread's agent offers these permission modes. */
  function modes(...values: string[]) {
    messageStore.controlsBySession[SID] = {
      descriptors: [{ id: CONTROL_IDS.permissionMode, label: 'Mode', default: 'default', options: values.map((value) => ({ value, label: value })) }],
      values: {},
    };
  }

  it('/plan and /code switch the mode, also while the agent works, and are not sent', () => {
    modes('default', 'plan', 'acceptEdits');
    messageStore.setIsRunning(SID, true);
    expect(messageStore.submitCommand(SID, '/plan')).toBe('sent');
    expect(messageStore.getMode(SID)).toBe('plan');
    expect(mockGroveBench.setMode).toHaveBeenLastCalledWith(SID, 'plan');
    messageStore.sendCommand(SID, '/code');
    expect(messageStore.getMode(SID)).toBe('default');
    expect(mockGroveBench.setMode).toHaveBeenLastCalledWith(SID, 'default');
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    expect(messageStore.getQueue(SID)).toEqual([]);
    expect(messageStore.getMessages(SID)).toEqual([]);
  });

  it('switches the mode on /plan before the controls have loaded', () => {
    messageStore.sendCommand(SID, '/plan');
    expect(messageStore.getMode(SID)).toBe('plan');
    expect(mockGroveBench.setMode).toHaveBeenCalledWith(SID, 'plan');
  });

  it('shows the old mode again, and says so, when the switch fails', async () => {
    messageStore.modeBySession[SID] = 'acceptEdits';
    mockGroveBench.setMode.mockRejectedValueOnce(new Error('no such mode'));
    messageStore.sendCommand(SID, '/plan');
    await vi.waitFor(() => expect(messageStore.getMode(SID)).toBe('acceptEdits'));
    expect(messageStore.getMessages(SID)).toEqual([expect.objectContaining({ kind: 'system', level: 'warning' })]);
  });

  it('keeps a mode picked after the one that failed', async () => {
    let fail!: (e: Error) => void;
    mockGroveBench.setMode.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const first = messageStore.setMode(SID, 'plan');
    await messageStore.setMode(SID, 'readSafe');
    fail(new Error('no such mode'));
    await first;
    expect(messageStore.getMode(SID)).toBe('readSafe');
  });

  it('sends the message queued behind a /plan that waited in the queue', () => {
    modes('default', 'acceptEdits');
    messageStore.setIsRunning(SID, true);
    messageStore.submitCommand(SID, '/plan');
    messageStore.submitMessage(SID, { displayText: 'next', outgoing: 'next' });
    // The thread was handed to an agent with Plan mode meanwhile.
    modes('default', 'plan');
    messageStore.setIsRunning(SID, false);
    messageStore.flushQueue(SID);
    expect(mockGroveBench.setMode).toHaveBeenCalledWith(SID, 'plan');
    expect(mockGroveBench.sendMessage.mock.calls.map((c) => c[1])).toEqual(['next']);
  });

  it("leaves the mode alone for an agent without Plan mode, which takes /plan as text", () => {
    modes('default', 'acceptEdits', 'readSafe');
    messageStore.modeBySession[SID] = 'acceptEdits';
    messageStore.sendCommand(SID, '/plan');
    expect(messageStore.getMode(SID)).toBe('acceptEdits');
    messageStore.sendCommand(SID, '/code');
    expect(messageStore.getMode(SID)).toBe('acceptEdits');
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, '/plan', undefined, undefined, SENT);
  });
});

describe('getLastTurnFileChanges', () => {
  it('returns empty when no messages', () => {
    expect(messageStore.getLastTurnFileChanges(SID)).toEqual([]);
  });

  it('returns empty when no result message', () => {
    messageStore.addUserMessage(SID, 'edit the file');
    expect(messageStore.getLastTurnFileChanges(SID)).toEqual([]);
  });

  it('returns Edit/Write calls from last turn grouped by file', () => {
    // Simulate a turn: user → tool_call(Edit) → tool_result → tool_call(Edit) → tool_result → result
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: '1', text: 'fix bug' },
      { kind: 'tool_call', id: '2', toolName: 'Edit', toolInput: { file_path: '/src/a.ts', old_string: 'x', new_string: 'y' }, toolUseId: 'e1', uuid: 'u1', pending: false },
      { kind: 'tool_call', id: '3', toolName: 'Edit', toolInput: { file_path: '/src/a.ts', old_string: 'p', new_string: 'q' }, toolUseId: 'e2', uuid: 'u2', pending: false },
      { kind: 'tool_call', id: '4', toolName: 'Write', toolInput: { file_path: '/src/b.ts', content: 'new file' }, toolUseId: 'e3', uuid: 'u3', pending: false },
      { kind: 'tool_call', id: '5', toolName: 'Read', toolInput: { file_path: '/src/c.ts' }, toolUseId: 'r1', uuid: 'u4', pending: false },
      { kind: 'result', id: '6', subtype: 'success', isError: false },
    ] as any;

    const changes = messageStore.getLastTurnFileChanges(SID);
    expect(changes).toHaveLength(2); // /src/a.ts and /src/b.ts (Read excluded)
    expect(changes.find(c => c.filePath === '/src/a.ts')!.edits).toHaveLength(2);
    expect(changes.find(c => c.filePath === '/src/b.ts')!.edits).toHaveLength(1);
  });

  it('excludes errored tool calls', () => {
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: '1', text: 'edit' },
      { kind: 'tool_call', id: '2', toolName: 'Edit', toolInput: { file_path: '/src/a.ts' }, toolUseId: 'e1', uuid: 'u1', pending: false, isError: true },
      { kind: 'result', id: '3', subtype: 'success', isError: false },
    ] as any;

    expect(messageStore.getLastTurnFileChanges(SID)).toEqual([]);
  });
});

describe('resolveStaleToolCalls', () => {
  it('marks pending tool calls as resolved when session not running', () => {
    messageStore.messagesBySession[SID] = [
      { kind: 'tool_call', id: '1', toolName: 'Bash', toolInput: {}, toolUseId: 'tu-stale', uuid: 'u', pending: true },
    ] as any;
    messageStore.setIsRunning(SID, false);

    messageStore.resolveStaleToolCalls(SID);

    const tc = messageStore.getMessages(SID)[0] as any;
    expect(tc.pending).toBe(false);
  });

  it('does not touch pending calls when session is running', () => {
    messageStore.messagesBySession[SID] = [
      { kind: 'tool_call', id: '1', toolName: 'Bash', toolInput: {}, toolUseId: 'tu-active', uuid: 'u', pending: true },
    ] as any;
    messageStore.setIsRunning(SID, true);

    messageStore.resolveStaleToolCalls(SID);

    const tc = messageStore.getMessages(SID)[0] as any;
    expect(tc.pending).toBe(true);
  });
});

describe('applyTurnState (main says how a replayed history ends)', () => {
  const midTurn: AgentEvent[] = [
    { type: 'user_message', text: 'Run the tests', uuid: 'u1' },
    { type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'tu-1', uuid: 'a1' },
  ];
  const asks: AgentEvent[] = [
    ...midTurn,
    { type: 'permission_request', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'tu-1', requestId: 'perm-1' },
    {
      type: 'permission_request', toolName: 'AskUserQuestion', toolInput: {}, toolUseId: 'tu-2', requestId: 'perm-2', toolCategory: 'question',
      toolView: { kind: 'question', questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }] }] },
    },
    { type: 'elicitation_request', requestId: 'elicit-1', request: { serverName: 'deploy', message: 'Which env?', mode: 'form', requestedSchema: { type: 'object' } } },
    { type: 'limit_request', requestId: 'limit-1', limit: 'turnToolCalls', used: 100, reachedAt: 100, nextAllowance: 200 },
  ];
  const byKind = (kind: string) => messageStore.getMessages(SID).find((m) => m.kind === kind) as any;

  it('shows a history cut off mid-turn as not running when main has no turn', () => {
    messageStore.replayEvents(SID, midTurn);
    expect(messageStore.getIsRunning(SID)).toBe(true);

    messageStore.applyTurnState(SID, IDLE_TURN, false);

    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(messageStore.getActivity(SID).activity).toBe('idle');
    expect(byKind('tool_call').pending).toBe(false);
  });

  it('keeps it running when main says the turn is', () => {
    messageStore.replayEvents(SID, [...midTurn, { type: 'process_exit' }, { type: 'user_message', text: 'Again', uuid: 'u2' }]);
    expect(messageStore.getIsRunning(SID)).toBe(false);

    messageStore.applyTurnState(SID, { midTurn: true, pendingPromptIds: [], agentLive: true }, false);

    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('settles the prompts main no longer waits on, and leaves open the ones it does', () => {
    messageStore.replayEvents(SID, asks);

    messageStore.applyTurnState(SID, { midTurn: true, pendingPromptIds: ['perm-1', 'elicit-1'], agentLive: true }, false);

    expect(byKind('permission')).toMatchObject({ requestId: 'perm-1', resolved: false });
    expect(byKind('tool_call')).toMatchObject({ toolUseId: 'tu-1', awaitingPermission: true });
    expect(byKind('question')).toMatchObject({ requestId: 'perm-2', resolved: true });
    expect(byKind('elicitation')).toMatchObject({ requestId: 'elicit-1', resolved: false });
    expect(byKind('limit')).toMatchObject({ requestId: 'limit-1', resolved: true, decision: 'stop' });
    expect(messageStore.needsInput(SID)).toBe(true);
  });

  it('settles them all for a thread main holds nothing for, even one it says is running', () => {
    messageStore.replayEvents(SID, asks);

    messageStore.applyTurnState(SID, { midTurn: true, pendingPromptIds: [], agentLive: true }, false);

    expect(byKind('permission')).toMatchObject({ resolved: true, decision: 'deny' });
    expect(byKind('tool_call').awaitingPermission).toBe(false);
    expect(byKind('elicitation')).toMatchObject({ resolved: true, action: 'cancel' });
    expect(messageStore.needsInput(SID)).toBe(false);
  });

  it('stays working on a prompt sent before the history loaded, past the old turns it replays', () => {
    messageStore.addUserMessage(SID, 'Add a test');
    messageStore.clearSession(SID);
    expect(messageStore.isAwaitingResponse(SID)).toBe(true);
    messageStore.replayEvents(SID, [...midTurn, { type: 'result', subtype: 'success', isError: false }]);

    messageStore.applyTurnState(SID, IDLE_TURN, true);

    expect(messageStore.getIsRunning(SID)).toBe(true);
    // Still waiting on the reply: the agent connecting doesn't end it.
    messageStore.ingestEvent(SID, { type: 'system_init', sessionId: 'p', model: 'm', tools: [] });
    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('forgets a prompt still waiting once its pane closes', () => {
    messageStore.addUserMessage(SID, 'Add a test');
    messageStore.dropAwaitingResponse(SID);
    expect(messageStore.isAwaitingResponse(SID)).toBe(false);
  });

  const call = (toolUseId: string) => messageStore.getMessages(SID).find((m) => m.kind === 'tool_call' && m.toolUseId === toolUseId) as any;
  const later: AgentEvent[] = [
    { type: 'user_message', text: 'Again', uuid: 'u2' },
    { type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'tu-2', uuid: 'a2' },
  ];

  // The agent exited (or the app quit) during tu-1: nothing answered it.
  it('settles a tool call an earlier turn left cut off, though main says a later turn is running', () => {
    messageStore.replayEvents(SID, [...midTurn, { type: 'process_exit' }, ...later]);

    messageStore.applyTurnState(SID, { midTurn: true, pendingPromptIds: [], agentLive: true }, false);

    expect(call('tu-1').pending).toBe(false);
    expect(call('tu-2').pending).toBe(true);
  });

  it('settles one a turn ended without answering, but not a background subagent\'s, which works on', () => {
    messageStore.replayEvents(SID, [
      ...midTurn,
      { type: 'assistant_tool_use', toolName: 'Agent', toolInput: { prompt: 'watch the build' }, toolUseId: 'tu-agent', uuid: 'a3' },
      { type: 'task_started', taskId: 'bg-1', toolUseId: 'tu-agent', description: 'watch the build' },
      { type: 'tool_result', toolUseId: 'tu-agent', content: 'Started in the background' },
      { type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm run build' }, toolUseId: 'tu-sub', uuid: 'a4', parentToolUseId: 'tu-agent' },
      { type: 'result', subtype: 'error_during_execution', isError: true },
      ...later,
    ]);

    messageStore.applyTurnState(SID, { midTurn: true, pendingPromptIds: [], agentLive: true }, false);

    expect(call('tu-1').pending).toBe(false);
    expect(call('tu-sub').pending).toBe(true);
    expect(call('tu-2').pending).toBe(true);
  });
});

describe('stillAwaitingResponse (a prompt waiting, against the page a pane loaded)', () => {
  const prompt = (uuid: string, text = 'Run the tests'): AgentEvent => ({ type: 'user_message', text, uuid });
  const reply: AgentEvent = { type: 'assistant_text', text: 'Done', uuid: 'r' };
  const done: AgentEvent = { type: 'result', subtype: 'success', isError: false };

  /** What the chat showed (`shown`), then a prompt sent; the pane reloads. */
  function sendThenReload(shown: AgentEvent[]) {
    messageStore.replayEvents(SID, shown);
    messageStore.addUserMessage(SID, 'And the linter');
    const before = messageStore.pendingPrompt(SID);
    messageStore.clearSession(SID);
    return before;
  }

  it('waits while main has not logged the prompt, past the older turns the page ends', () => {
    const before = sendThenReload([prompt('u1'), done]);
    expect(before).toEqual({ after: 'u1', nth: 1 });
    expect(messageStore.stillAwaitingResponse(SID, before, [prompt('u1'), done])).toBe(true);
  });

  it('waits while the prompt\'s turn runs in the page', () => {
    const before = sendThenReload([prompt('u1'), done]);
    expect(messageStore.stillAwaitingResponse(SID, before, [prompt('u1'), done, prompt('u2', 'And the linter'), reply])).toBe(true);
  });

  it('does not wait once the page holds the end of the prompt\'s turn', () => {
    const before = sendThenReload([prompt('u1'), done]);
    expect(messageStore.stillAwaitingResponse(SID, before, [prompt('u1'), done, prompt('u2', 'And the linter'), reply, done])).toBe(false);
    // An exit ends it too.
    expect(messageStore.stillAwaitingResponse(SID, before, [prompt('u1'), done, prompt('u2', 'And the linter'), { type: 'process_exit' }])).toBe(false);
  });

  it('finds a prompt main echoed by its uuid', () => {
    messageStore.replayEvents(SID, [prompt('u1'), done]);
    messageStore.addUserMessage(SID, 'And the linter');
    // Echoed before the reload: the chat has its uuid.
    messageStore.ingestEvent(SID, prompt('u2', 'And the linter'));
    const before = messageStore.pendingPrompt(SID);
    messageStore.clearSession(SID);

    expect(before).toEqual({ after: 'u2', nth: 0 });
    expect(messageStore.stillAwaitingResponse(SID, before, [prompt('u1'), done, prompt('u2'), reply])).toBe(true);
    expect(messageStore.stillAwaitingResponse(SID, before, [prompt('u1'), done, prompt('u2'), reply, done])).toBe(false);
  });

  it('does not wait on a new thread\'s first prompt that main answered before the page', () => {
    messageStore.addUserMessage(SID, 'Add a test');
    const before = messageStore.pendingPrompt(SID);
    messageStore.clearSession(SID);
    expect(before).toEqual({ after: null, nth: 1 });
    expect(messageStore.stillAwaitingResponse(SID, before, [{ type: 'status', message: 'Creating worktree…' }])).toBe(true);
    expect(messageStore.stillAwaitingResponse(SID, before, [prompt('u1', 'Add a test'), reply, done])).toBe(false);
  });

  it('waits on a prompt sent while the page loaded: main read the page first', () => {
    const before = sendThenReload([prompt('u1'), done]);
    messageStore.addUserMessage(SID, 'And the tests');
    expect(messageStore.stillAwaitingResponse(SID, before, [prompt('u1'), done, prompt('u2', 'And the linter'), reply, done])).toBe(true);
  });

  it('is false with nothing waiting', () => {
    messageStore.replayEvents(SID, [prompt('u1'), done]);
    expect(messageStore.pendingPrompt(SID)).toBeNull();
    expect(messageStore.stillAwaitingResponse(SID, null, [prompt('u1'), done])).toBe(false);
  });
});

describe('settlePrompts (one way to settle unanswered prompts, for every caller)', () => {
  const ev = (e: Record<string, unknown>) => e as unknown as AgentEvent;
  const asks: AgentEvent[] = [
    ev({ type: 'user_message', text: 'Ship it', uuid: 'u1' }),
    ev({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'tu-1', uuid: 'a1' }),
    ev({ type: 'permission_request', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'tu-1', requestId: 'perm-1' }),
    ev({
      type: 'permission_request', toolName: 'AskUserQuestion', toolInput: {}, toolUseId: 'tu-2', requestId: 'perm-2', toolCategory: 'question',
      toolView: { kind: 'question', questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }] }] },
    }),
    ev({ type: 'elicitation_request', requestId: 'elicit-1', request: { serverName: 'deploy', message: 'Which env?', mode: 'form', requestedSchema: { type: 'object' } } }),
    ev({ type: 'limit_request', requestId: 'limit-1', limit: 'turnToolCalls', used: 100, reachedAt: 100, nextAllowance: 200 }),
  ];
  /** How each message ended up, without its generated id. */
  const outcome = (msgs: readonly unknown[]) => msgs.map((m) => {
    const { kind, resolved, decision, action, pending, awaitingPermission } = m as Record<string, unknown>;
    return { kind, resolved, decision, action, pending, awaitingPermission };
  });

  it('settles a stopped thread, a reloaded one and an older page alike', async () => {
    messageStore.replayEvents(SID, asks);
    messageStore.markSessionStopped(SID);
    const stopped = outcome(messageStore.getMessages(SID));
    messageStore.destroySession(SID);

    messageStore.replayEvents(SID, asks);
    messageStore.applyTurnState(SID, IDLE_TURN, false);
    const reloaded = outcome(messageStore.getMessages(SID));
    messageStore.destroySession(SID);

    // An older page, with a newer prompt loaded after it.
    messageStore.replayEvents(SID, [ev({ type: 'user_message', text: 'Next', uuid: 'u9' })], undefined, 200);
    messageStore.setPagination(SID, 201, 200);
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({ events: asks, totalCount: 201, startIndex: 0, turn: IDLE_TURN });
    await messageStore.loadOlderEvents(SID);
    const older = outcome(messageStore.getMessages(SID).slice(0, -1));

    expect(reloaded).toEqual(stopped);
    expect(older).toEqual(stopped);
    expect(stopped).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'permission', resolved: true, decision: 'deny' }),
      expect.objectContaining({ kind: 'question', resolved: true }),
      expect.objectContaining({ kind: 'elicitation', resolved: true, action: 'cancel' }),
      expect.objectContaining({ kind: 'limit', resolved: true, decision: 'stop' }),
      expect.objectContaining({ kind: 'tool_call', pending: false, awaitingPermission: false }),
    ]));
  });

  it('keeps open in an older page the prompts main still waits on', async () => {
    messageStore.replayEvents(SID, [ev({ type: 'user_message', text: 'Next', uuid: 'u9' })], undefined, 200);
    messageStore.setPagination(SID, 201, 200);
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({
      events: asks, totalCount: 201, startIndex: 0, turn: { midTurn: true, pendingPromptIds: ['perm-1', 'limit-1'], agentLive: true },
    });

    await messageStore.loadOlderEvents(SID);

    const msgs = messageStore.getMessages(SID) as any[];
    expect(msgs.find((m) => m.kind === 'permission')).toMatchObject({ requestId: 'perm-1', resolved: false });
    expect(msgs.find((m) => m.kind === 'tool_call')).toMatchObject({ toolUseId: 'tu-1', awaitingPermission: true });
    expect(msgs.find((m) => m.kind === 'limit')).toMatchObject({ resolved: false });
    expect(msgs.find((m) => m.kind === 'question')).toMatchObject({ resolved: true });
    expect(msgs.find((m) => m.kind === 'elicitation')).toMatchObject({ resolved: true, action: 'cancel' });
  });

  it('returns the same list when there is nothing to settle', () => {
    messageStore.replayEvents(SID, [ev({ type: 'user_message', text: 'Hi', uuid: 'u1' })]);
    const msgs = messageStore.getMessages(SID);
    expect(settlePrompts(msgs)).toBe(msgs);
  });

  /** The turn's own call, a subagent it waits on, and one in the background
   *  (its Agent call returned, its task runs), each running a command. */
  function seedSubagents() {
    const call = (toolUseId: string, extra: Record<string, unknown> = {}) =>
      ({ kind: 'tool_call', id: toolUseId, uuid: toolUseId, toolUseId, toolName: 'Bash', toolInput: { command: 'npm test' }, pending: true, ...extra });
    messageStore.messagesBySession = {
      ...messageStore.messagesBySession,
      [SID]: [
        call('own'),
        call('fg', { toolName: 'Agent', toolInput: { subagent_type: 'Explore', prompt: 'Look' } }),
        call('fg-child', { parentToolUseId: 'fg' }),
        call('bg', { toolName: 'Agent', toolInput: { subagent_type: 'general-purpose', prompt: 'Check' }, pending: false }),
        call('bg-child', { parentToolUseId: 'bg' }),
      ] as never,
    };
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'task-bg', toolUseId: 'bg', description: 'Check', taskType: 'local_agent' });
  }
  const pendingById = () => Object.fromEntries(messageStore.getMessages(SID).map((m) => [(m as { toolUseId: string }).toolUseId, (m as { pending: boolean }).pending]));

  it("an interrupt leaves a background subagent's running calls running: it works on after the turn", () => {
    seedSubagents();
    messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
    expect(pendingById()).toEqual({ own: false, fg: false, 'fg-child': false, bg: false, 'bg-child': true });
  });

  it("leaves running what a subagent under a background one is at, after an interrupt and a reload", () => {
    const call = (toolUseId: string, toolName: string, parentToolUseId?: string) => ev({ type: 'assistant_tool_use', toolName, toolInput: {}, toolUseId, uuid: toolUseId, ...(parentToolUseId ? { parentToolUseId } : {}) });
    const events = [
      ev({ type: 'user_message', text: 'Go', uuid: 'u1' }),
      call('bg', 'Agent'),
      ev({ type: 'task_started', taskId: 'task-bg', toolUseId: 'bg', description: 'Check', taskType: 'local_agent' }),
      ev({ type: 'background_tasks_changed', tasks: [{ taskId: 'task-bg', description: 'Check', taskType: 'local_agent' }] }),
      ev({ type: 'tool_result', toolUseId: 'bg', content: 'Started', isError: false }),
      call('nested', 'Agent', 'bg'),
      ev({ type: 'task_started', taskId: 'task-nested', toolUseId: 'nested', description: 'Look', taskType: 'local_agent' }),
      call('nested-child', 'Bash', 'nested'),
      // A subagent the background one waits on isn't in the agent's list.
      ev({ type: 'background_tasks_changed', tasks: [{ taskId: 'task-bg', description: 'Check', taskType: 'local_agent' }] }),
      call('own', 'Bash'),
    ];
    const pending = () => messageStore.getMessages(SID).flatMap((m) => (m.kind === 'tool_call' && m.pending ? [m.toolUseId] : []));
    for (const e of events) messageStore.ingestEvent(SID, e);
    messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
    expect(pending()).toEqual(['nested', 'nested-child']);

    messageStore.destroySession(SID);
    messageStore.replayEvents(SID, [...events, ev({ type: 'result', subtype: 'success', isError: false })]);
    expect(pending()).toEqual(['nested', 'nested-child']);
    // As a pane does once the page is in.
    messageStore.applyTurnState(SID, { midTurn: false, pendingPromptIds: [], agentLive: true, backgroundTasks: [{ taskId: 'task-bg', description: 'Check', taskType: 'local_agent' }] }, false);
    expect(pending()).toEqual(['nested', 'nested-child']);

    // With its agent gone, none of them runs.
    messageStore.applyTurnState(SID, IDLE_TURN, false);
    expect(pending()).toEqual([]);
  });

  it("counts on a background subagent's running call as the turn ends, and no longer the turn's own", () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const e of [
        ev({ type: 'assistant_tool_use', toolName: 'Agent', toolInput: {}, toolUseId: 'bg', uuid: 'bg' }),
        ev({ type: 'task_started', taskId: 'task-bg', toolUseId: 'bg', description: 'Check', taskType: 'local_agent' }),
        ev({ type: 'tool_result', toolUseId: 'bg', content: 'Started', isError: false }),
        ev({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: {}, toolUseId: 'bg-child', uuid: 'c', parentToolUseId: 'bg' }),
        ev({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: {}, toolUseId: 'own', uuid: 'o' }),
      ]) messageStore.ingestEvent(SID, e);
      vi.advanceTimersByTime(20_000);
      messageStore.ingestEvent(SID, ev({ type: 'result', subtype: 'success', isError: false }));
      expect(messageStore.getToolSeconds(SID, 'bg-child')).toBe(20);
      expect(messageStore.getToolSeconds(SID, 'own')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles a background subagent's calls too when the agent itself stopped", () => {
    seedSubagents();
    messageStore.markSessionStopped(SID);
    expect(pendingById()['bg-child']).toBe(false);
  });

  it("an interrupt leaves a background subagent's prompts open, and closes the stopped turn's", () => {
    seedSubagents();
    const ask = (toolUseId: string) => ev({ type: 'permission_request', requestId: `perm-${toolUseId}`, toolUseId, toolName: 'Bash', toolInput: { command: 'npm test' } });
    // 'flow': a workflow's agent, whose call the thread never shows.
    for (const id of ['own', 'fg-child', 'bg-child', 'flow']) messageStore.ingestEvent(SID, ask(id));
    messageStore.ingestEvent(SID, ev({ type: 'elicitation_request', requestId: 'mcp', request: { serverName: 'jira', message: 'Which one?' } }));
    messageStore.ingestEvent(SID, ev({ type: 'limit_request', requestId: 'limit', limit: 'dailySpend', used: 5, reachedAt: 5, nextAllowance: 10 }));
    const waiting = () => messageStore.getMessages(SID).flatMap((m) => ('requestId' in m && !m.resolved ? [m.requestId] : []));

    messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
    expect(waiting()).toEqual(['perm-bg-child', 'perm-flow', 'mcp', 'limit']);
    expect(messageStore.getMessages(SID).find((m) => m.kind === 'tool_call' && m.toolUseId === 'bg-child')).toMatchObject({ pending: true, awaitingPermission: true });

    // Main says which of the rest went with the turn.
    messageStore.ingestEvent(SID, ev({ type: 'elicitation_resolved', requestId: 'mcp', action: 'cancel' }));
    expect(waiting()).toEqual(['perm-bg-child', 'perm-flow', 'limit']);
  });

  describe('what asks while a stop is under way', () => {
    const ask = (toolUseId: string) => ev({ type: 'permission_request', requestId: `perm-${toolUseId}`, toolUseId, toolName: 'Bash', toolInput: { command: 'npm test' } });
    const modeSync = ev({ type: 'mode_sync', mode: 'default', source: 'session' });
    const waiting = () => messageStore.getMessages(SID).flatMap((m) => ('requestId' in m && !m.resolved ? [m.requestId] : []));

    it("shows a background subagent's permission prompt, and drops the stopped turn's own", () => {
      sessionStore.sessions = [{ id: SID, branch: 'b', repoPath: '/repo', status: 'running' }] as never;
      seedSubagents();
      // A subagent the background one started.
      messageStore.messagesBySession[SID] = [
        ...messageStore.getMessages(SID),
        { kind: 'tool_call', id: 'nested', uuid: 'nested', toolUseId: 'nested', toolName: 'Agent', toolInput: {}, pending: true, parentToolUseId: 'bg' },
        { kind: 'tool_call', id: 'nested-child', uuid: 'nested-child', toolUseId: 'nested-child', toolName: 'Bash', toolInput: {}, pending: true, parentToolUseId: 'nested' },
      ];
      messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });

      for (const id of ['own', 'fg-child', 'bg-child', 'nested-child']) messageStore.ingestEvent(SID, ask(id));

      expect(waiting()).toEqual(['perm-bg-child', 'perm-nested-child']);
      expect(messageStore.needsInput(SID)).toBe(true);
      expect(mockGroveBench.notify).toHaveBeenCalledTimes(2);
      messageStore.ingestEvent(SID, modeSync);
      expect(waiting()).toEqual(['perm-bg-child', 'perm-nested-child']);
    });

    it("holds a prompt whose call the thread doesn't show until the stop is over", () => {
      seedSubagents();
      messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
      messageStore.ingestEvent(SID, ask('ended'));
      messageStore.ingestEvent(SID, ask('flow'));
      messageStore.ingestEvent(SID, ev({ type: 'permission_resolved', requestId: 'perm-ended', toolUseId: 'ended', decision: 'deny' }));
      expect(waiting()).toEqual([]);

      messageStore.ingestEvent(SID, modeSync);
      expect(waiting()).toEqual(['perm-flow']);
    });

    it("drops a background subagent's too when the agent itself is stopping", () => {
      seedSubagents();
      messageStore.markSessionStopped(SID);
      messageStore.ingestEvent(SID, ask('bg-child'));
      expect(waiting()).toEqual([]);
    });

    it('shows MCP and limit questions still open once the stop is over', () => {
      seedSubagents();
      messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
      const mcp = (requestId: string) => ev({ type: 'elicitation_request', requestId, request: { serverName: 'jira', message: 'Which one?' } });
      messageStore.ingestEvent(SID, mcp('ended'));
      messageStore.ingestEvent(SID, mcp('open'));
      messageStore.ingestEvent(SID, ev({ type: 'limit_request', requestId: 'limit', limit: 'dailySpend', used: 5, reachedAt: 5, nextAllowance: 10 }));
      messageStore.ingestEvent(SID, ev({ type: 'elicitation_resolved', requestId: 'ended', action: 'cancel' }));
      expect(waiting()).toEqual([]);

      messageStore.ingestEvent(SID, modeSync);
      expect(waiting()).toEqual(['open', 'limit']);
    });

    it("holds what a background subagent asks when its start isn't in the loaded history", () => {
      messageStore.replayEvents(SID, [ev({ type: 'user_message', text: 'Go', uuid: 'u1' })]);
      messageStore.applyTurnState(SID, { midTurn: true, pendingPromptIds: [], agentLive: true, backgroundTasks: [{ taskId: 'task-bg', taskType: 'local_agent', description: 'Check' }] }, false);
      messageStore.ingestEvent(SID, ev({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: {}, toolUseId: 'bg-child', uuid: 'c', parentToolUseId: 'bg' }));
      messageStore.ingestEvent(SID, ev({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: {}, toolUseId: 'own', uuid: 'o' }));
      messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
      for (const id of ['bg-child', 'own', 'ended']) messageStore.ingestEvent(SID, ask(id));
      messageStore.ingestEvent(SID, ev({ type: 'elicitation_request', requestId: 'mcp', request: { serverName: 'jira', message: 'Which one?' } }));
      // Main says which went with the turn.
      messageStore.ingestEvent(SID, ev({ type: 'permission_resolved', requestId: 'perm-ended', toolUseId: 'ended', decision: 'deny' }));

      messageStore.ingestEvent(SID, modeSync);
      expect(waiting()).toEqual(['perm-bg-child', 'mcp']);
    });

    it('drops what came while the agent itself was stopping, though it had a background subagent', () => {
      seedSubagents();
      messageStore.markSessionStopped(SID);
      messageStore.ingestEvent(SID, ask('flow'));
      messageStore.ingestEvent(SID, modeSync);
      expect(waiting()).toEqual([]);
    });

    it('drops them when no background subagent could be asking', () => {
      messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
      messageStore.ingestEvent(SID, ev({ type: 'elicitation_request', requestId: 'late', request: { serverName: 'jira', message: 'Which one?' } }));
      messageStore.ingestEvent(SID, modeSync);
      expect(waiting()).toEqual([]);
    });
  });

  describe('a tool result for a permission with no answer logged', () => {
    const events = (isError: boolean) => [
      ev({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'tu', uuid: 'u' }),
      ev({ type: 'permission_request', requestId: 'r', toolUseId: 'tu', toolName: 'Bash', toolInput: { command: 'npm test' } }),
      ev({ type: 'tool_result', toolUseId: 'tu', content: 'x', isError }),
    ];
    const permission = () => messageStore.getMessages(SID).find((m) => m.kind === 'permission');

    it.each(['live', 'replayed'])('is no consent when the call failed (%s)', (how) => {
      if (how === 'live') for (const e of events(true)) messageStore.ingestEvent(SID, e);
      else messageStore.replayEvents(SID, events(true));
      expect(permission()).toMatchObject({ resolved: true, decision: 'deny', unanswered: true });
    });

    it.each(['live', 'replayed'])('still reads as allowed when the call worked (%s)', (how) => {
      if (how === 'live') for (const e of events(false)) messageStore.ingestEvent(SID, e);
      else messageStore.replayEvents(SID, events(false));
      expect(permission()).toMatchObject({ resolved: true, decision: 'allow' });
      expect(permission()).not.toHaveProperty('unanswered');
    });

    it('keeps an answer given, whatever the call came to', () => {
      const [call, request, failed] = events(true);
      for (const e of [call, request, ev({ type: 'permission_resolved', requestId: 'r', toolUseId: 'tu', decision: 'allow' }), failed]) messageStore.ingestEvent(SID, e);
      expect(permission()).toMatchObject({ resolved: true, decision: 'allow' });
      expect(permission()).not.toHaveProperty('unanswered');
    });
  });
});

describe('background task cleanup (delegates to backgroundTaskStore)', () => {
  // resolveStale's own logic is covered in backgroundTask.svelte.test.ts; this
  // guards that only a process exit (not a turn result) cleans up orphaned
  // running tasks, since background tasks outlive the turn and an interrupt.
  it('result event leaves running bg tasks alone', () => {
    backgroundTaskStore.tasksBySession[SID] = {
      't1': { taskId: 't1', description: 'still alive', status: 'running', totalTokens: 0, toolUses: 0, durationMs: 0 },
    };
    messageStore.setIsRunning(SID, true);

    messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', result: '', totalCostUsd: 0, durationMs: 100, isError: false });

    expect(backgroundTaskStore.get(SID)).toHaveLength(1);
  });

  it('process_exit cleans up orphaned running bg tasks', () => {
    backgroundTaskStore.tasksBySession[SID] = {
      't1': { taskId: 't1', description: 'orphan', status: 'running', totalTokens: 0, toolUses: 0, durationMs: 0 },
    };
    messageStore.setIsRunning(SID, true);

    messageStore.ingestEvent(SID, { type: 'process_exit' });

    expect(backgroundTaskStore.get(SID)).toHaveLength(0);
  });
});

describe('getters with defaults', () => {
  it('getMessages returns empty array for unknown session', () => {
    expect(messageStore.getMessages('unknown')).toEqual([]);
  });

  it('getMode returns default for unknown session', () => {
    expect(messageStore.getMode('unknown')).toBe('default');
  });

  it('getContextWindow returns 200k default', () => {
    expect(messageStore.getContextWindow('unknown')).toBe(200000);
  });

  it('getControlDescriptors returns an empty list for an unknown session', () => {
    expect(messageStore.getControlDescriptors('unknown')).toEqual([]);
  });

  it('getUsage returns zeros for unknown session', () => {
    const u = messageStore.getUsage('unknown');
    expect(u).toEqual({ inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });
  });
});

describe('session controls', () => {
  const descriptors = [
    { id: 'permissionMode', label: 'Mode', default: 'default', options: [{ value: 'default', label: 'Ask' }, { value: 'plan', label: 'Plan' }] },
    { id: 'thinking', label: 'Thinking', default: 'high', options: [{ value: 'off', label: 'Off' }, { value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] },
  ];

  it('controls_sync brings the model when the agent said it is on another', () => {
    messageStore.setModelOverride(SID, 'm1');
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: {} });
    expect(messageStore.getModel(SID)).toBe('m1');
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: {}, model: 'm2' });
    expect(messageStore.getModel(SID)).toBe('m2');
  });

  it('controls_sync installs the descriptors and values for the session', () => {
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: { thinking: 'low' } });

    expect(messageStore.getControlDescriptors(SID).map((d) => d.id)).toEqual(['permissionMode', 'thinking']);
    expect(messageStore.getControlValue(SID, 'thinking')).toBe('low');
  });

  it('getControlValue falls back to the descriptor default, and reads permissionMode from the mode store', () => {
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: {} });
    messageStore.modeBySession[SID] = 'plan';

    expect(messageStore.getControlValue(SID, 'thinking')).toBe('high');
    expect(messageStore.getControlValue(SID, 'permissionMode')).toBe('plan');
    expect(messageStore.getControlValue('unknown', 'thinking')).toBe('');
  });

  it('setControl reflects the value immediately and forwards it over IPC', async () => {
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: { thinking: 'high' } });

    const pending = messageStore.setControl(SID, 'thinking', 'low');
    expect(messageStore.getControlValue(SID, 'thinking')).toBe('low');
    await pending;

    expect(mockGroveBench.setControl).toHaveBeenCalledWith(SID, 'thinking', 'low');
  });

  it('setControl rolls back when main rejects the value', async () => {
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: { thinking: 'high' } });
    mockGroveBench.setControl.mockRejectedValueOnce(new Error('not offered on this model'));

    await messageStore.setControl(SID, 'thinking', 'low');

    expect(messageStore.getControlValue(SID, 'thinking')).toBe('high');
  });

  it('setControl on permissionMode routes through setMode', async () => {
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: {} });

    await messageStore.setControl(SID, 'permissionMode', 'plan');

    expect(messageStore.getMode(SID)).toBe('plan');
    expect(mockGroveBench.setMode).toHaveBeenCalledWith(SID, 'plan');
    expect(mockGroveBench.setControl).not.toHaveBeenCalled();
  });

  it('cycleControl walks the declared options in order and wraps', () => {
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: { thinking: 'off' } });

    for (const expected of ['low', 'high', 'off']) {
      messageStore.cycleControl(SID, 'thinking');
      expect(messageStore.getControlValue(SID, 'thinking')).toBe(expected);
    }
  });

  it('cycleMode uses the declared mode options instead of the built-in list', () => {
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: {} });
    messageStore.modeBySession[SID] = 'plan';

    messageStore.cycleMode(SID);

    // Declared list is [default, plan] — so plan wraps to default, not acceptEdits
    expect(messageStore.getMode(SID)).toBe('default');
  });

  it('cycleControl reaches a control that stands in for a well-known one (Alt+E on an ACP agent)', () => {
    const acp = [{ id: 'acp:effort', label: 'Effort', role: 'effort', default: 'low', options: [
      { value: 'low', label: 'Low' }, { value: 'high', label: 'High' },
    ] }];
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors: acp, values: { 'acp:effort': 'low' } } as AgentEvent);

    messageStore.cycleControl(SID, 'effort');

    expect(mockGroveBench.setControl).toHaveBeenCalledWith(SID, 'acp:effort', 'high');
  });

  it('cycleControl on permissionMode still works before any descriptors arrive', () => {
    messageStore.modeBySession[SID] = 'default';

    messageStore.cycleControl(SID, 'permissionMode');

    expect(messageStore.getMode(SID)).toBe('acceptEdits');
  });

  it('loadControls fetches once and keeps a controls_sync that landed mid-fetch', async () => {
    let resolveFetch: (v: unknown) => void = () => {};
    mockGroveBench.getControls.mockImplementationOnce(() => new Promise((r) => { resolveFetch = r; }));

    const loading = messageStore.loadControls(SID);
    messageStore.ingestEvent(SID, { type: 'controls_sync', descriptors, values: { thinking: 'low' } });
    resolveFetch({ descriptors, values: { thinking: 'high' } });
    await loading;

    expect(messageStore.getControlValue(SID, 'thinking')).toBe('low');

    await messageStore.loadControls(SID);
    expect(mockGroveBench.getControls).toHaveBeenCalledTimes(1);
  });
});

describe('loadSystemInfo', () => {
  it("takes what main says the thread's agent has", async () => {
    const info = { tools: [], agents: [], skills: ['review'], slashCommands: ['review'], mcpServers: [{ name: 'linear', status: 'connected' }] };
    mockGroveBench.getSystemInfo.mockResolvedValueOnce(info);
    await messageStore.loadSystemInfo(SID);
    expect(messageStore.getSystemInfo(SID)).toEqual(info);
  });

  it('keeps what it has when main knows nothing', async () => {
    const info = { tools: [], agents: [], skills: ['review'], slashCommands: [], mcpServers: [] };
    messageStore.setSystemInfo(SID, info);
    mockGroveBench.getSystemInfo.mockResolvedValueOnce(null);
    await messageStore.loadSystemInfo(SID);
    expect(messageStore.getSystemInfo(SID)).toEqual(info);
  });
});

describe('loadContextUsage', () => {
  it("shows the context main saved, which the history doesn't keep", async () => {
    mockGroveBench.getContextUsage.mockResolvedValueOnce({ inputTokens: 12, cacheReadTokens: 42_000, cacheCreationTokens: 1_000, contextWindow: 1_000_000 });
    await messageStore.loadContextUsage(SID);
    expect(messageStore.getUsage(SID)).toEqual({ inputTokens: 12, cacheReadTokens: 42_000, cacheCreationTokens: 1_000 });
    expect(messageStore.getContextWindow(SID)).toBe(1_000_000);
  });

  it('takes whose window it is from main, over what the replayed page said', async () => {
    messageStore.setModelOverride(SID, 'small');
    messageStore.replayEvents(SID, [{ type: 'result', subtype: 'success', isError: false, contextWindow: 1_000_000 }]);
    mockGroveBench.getContextUsage.mockResolvedValueOnce({ inputTokens: 12, cacheReadTokens: 0, cacheCreationTokens: 0, contextWindow: 1_000_000, windowModel: 'big' });
    await messageStore.loadContextUsage(SID);
    expect(messageStore.reportedWindow(SID)).toEqual({ size: 1_000_000, model: 'big' });
  });

  it('keeps live figures that came while it was asked for, and is quiet when there are none', async () => {
    let answer!: (u: import('../../shared/types.js').ThreadContextUsage | null) => void;
    mockGroveBench.getContextUsage.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const loading = messageStore.loadContextUsage(SID);
    messageStore.ingestEvent(SID, { type: 'usage', inputTokens: 99, outputTokens: 1, cacheReadTokens: 50_000, cacheCreationTokens: 0 });
    answer({ inputTokens: 1, cacheReadTokens: 2, cacheCreationTokens: 3, noCacheSplit: true });
    await loading;
    expect(messageStore.getUsage(SID)).toEqual({ inputTokens: 99, cacheReadTokens: 50_000, cacheCreationTokens: 0 });

    messageStore.destroyAllSessions();
    mockGroveBench.getContextUsage.mockResolvedValueOnce(null);
    await messageStore.loadContextUsage(SID);
    expect(messageStore.getUsage(SID)).toEqual({ inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });
  });

  it("replaces what a pane mounted again saw last with main's newer figures", async () => {
    messageStore.ingestEvent(SID, { type: 'usage', inputTokens: 5, outputTokens: 1, cacheReadTokens: 10_000, cacheCreationTokens: 0 });
    // The pane unmounts; turns go on in main; it mounts again.
    mockGroveBench.getContextUsage.mockResolvedValueOnce({ inputTokens: 8, cacheReadTokens: 60_000, cacheCreationTokens: 2_000, contextWindow: 1_000_000 });
    await messageStore.loadContextUsage(SID);
    expect(messageStore.getUsage(SID)).toEqual({ inputTokens: 8, cacheReadTokens: 60_000, cacheCreationTokens: 2_000 });
    expect(messageStore.getContextWindow(SID)).toBe(1_000_000);
  });

  it('empties the meter when the agent starts a new conversation, live only', async () => {
    mockGroveBench.getContextUsage.mockResolvedValueOnce({ inputTokens: 8, cacheReadTokens: 60_000, cacheCreationTokens: 2_000, contextWindow: 1_000_000 });
    await messageStore.loadContextUsage(SID);
    messageStore.ingestEvent(SID, { type: 'status', message: 'starts afresh', newConversation: true });
    expect(messageStore.getUsage(SID)).toEqual({ inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });

    // An old one replayed from the history leaves main's figures.
    mockGroveBench.getContextUsage.mockResolvedValueOnce({ inputTokens: 8, cacheReadTokens: 60_000, cacheCreationTokens: 2_000 });
    await messageStore.loadContextUsage(SID);
    messageStore.replayEvents(SID, [{ type: 'status', message: 'starts afresh', newConversation: true }]);
    expect(messageStore.getUsage(SID)).toEqual({ inputTokens: 8, cacheReadTokens: 60_000, cacheCreationTokens: 2_000 });

    // A reset while main was asked: its answer may be from before it.
    let answer!: (u: import('../../shared/types.js').ThreadContextUsage | null) => void;
    mockGroveBench.getContextUsage.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const loading = messageStore.loadContextUsage(SID);
    messageStore.ingestEvent(SID, { type: 'status', message: 'starts afresh', newConversation: true });
    answer({ inputTokens: 8, cacheReadTokens: 60_000, cacheCreationTokens: 2_000 });
    await loading;
    expect(messageStore.getUsage(SID)).toEqual({ inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });
  });
});

describe('updateMcpServers', () => {
  it('replaces the MCP snapshot while preserving other system info', () => {
    messageStore.setSystemInfo(SID, { tools: ['Read'], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'connected' }] });

    messageStore.updateMcpServers(SID, [
      { name: 'docs', status: 'failed', error: 'boom' },
      { name: 'search', status: 'connected', toolCount: 3 },
    ]);

    const info = messageStore.getSystemInfo(SID);
    expect(info.tools).toEqual(['Read']);
    expect(info.mcpServers).toEqual([
      { name: 'docs', status: 'failed' },
      { name: 'search', status: 'connected' },
    ]);
  });

  it('records servers for an agent that never reported them at startup', () => {
    messageStore.updateMcpServers('uninitialized', [{ name: 'docs', status: 'connected' }]);
    expect(messageStore.getSystemInfo('uninitialized')).toMatchObject({
      tools: [],
      mcpServers: [{ name: 'docs', status: 'connected' }],
    });
  });

  it('keeps the full live list until it is cleared, leaving the last known status', () => {
    const live = [{ name: 'search', status: 'connected' as const, toolCount: 1, tools: [{ name: 'find' }] }];
    messageStore.updateMcpServers(SID, live);
    expect(messageStore.getLiveMcpServers(SID)).toEqual(live);

    messageStore.clearLiveMcpServers(SID);
    expect(messageStore.getLiveMcpServers(SID)).toEqual([]);
    expect(messageStore.getSystemInfo(SID).mcpServers).toEqual([{ name: 'search', status: 'connected' }]);
  });
});

describe('ingestEvent — user_message UUID stamping', () => {
  it('shows a sent prompt at once with its time, then the time main logged', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 5_000 });
    try {
      messageStore.addUserMessage(SID, 'hi');
      expect((messageStore.getMessages(SID)[0] as ChatUserMessage).sentAt).toBe(5_000);

      messageStore.ingestEvent(SID, { type: 'user_message', text: 'hi', uuid: 'u1', at: 5_020 });
      expect((messageStore.getMessages(SID)[0] as ChatUserMessage).sentAt).toBe(5_020);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the time from history, and gives older history none', () => {
    messageStore.replayEvents(SID, [
      { type: 'user_message', text: 'old', uuid: 'u1' },
      { type: 'user_message', text: 'new', uuid: 'u2', at: 7_000 },
    ]);
    const [old, recent] = messageStore.getMessages(SID) as ChatUserMessage[];
    expect(old).not.toHaveProperty('sentAt');
    expect(recent.sentAt).toBe(7_000);
  });

  it('swaps just-sent images for the saved copies once main has saved them', () => {
    messageStore.addUserMessage(SID, 'look', [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AA' }]);
    const saved = [{ file: `${'a'.repeat(32)}.png`, name: 'shot.png' }];

    messageStore.ingestEvent(SID, { type: 'user_message', text: 'look', uuid: 'u-img', images: saved });

    const msg = messageStore.getMessages(SID)[0] as ChatUserMessage;
    expect(msg.uuid).toBe('u-img');
    expect(msg.images).toEqual(saved);
  });

  it('keeps the inline images when not all of them were saved', () => {
    const inline = [
      { name: 'a.png', dataUrl: 'data:image/png;base64,AA' },
      { name: 'b.png', dataUrl: 'data:image/png;base64,BB' },
    ];
    messageStore.addUserMessage(SID, 'look', inline);

    messageStore.ingestEvent(SID, {
      type: 'user_message', text: 'look', uuid: 'u-img', images: [{ file: `${'a'.repeat(32)}.png`, name: 'a.png' }],
    });

    expect((messageStore.getMessages(SID)[0] as ChatUserMessage).images).toEqual(inline);
  });

  it('swaps attached files shown by name for the ones main saved', () => {
    messageStore.addUserMessage(SID, 'read these', undefined, [
      { name: 'a.pdf', mediaType: 'application/pdf', size: 3 },
      { name: 'b.zip', mediaType: 'application/zip', size: 3 },
    ]);
    // b.zip could not be saved, so it drops off.
    const saved = [{ file: `${'a'.repeat(32)}.pdf`, name: 'a.pdf', mediaType: 'application/pdf', size: 3 }];

    messageStore.ingestEvent(SID, { type: 'user_message', text: 'read these', uuid: 'u-files', files: saved });

    expect((messageStore.getMessages(SID)[0] as ChatUserMessage).attachments).toEqual(saved);
  });

  it('stamps UUID onto the most recent UUID-less user message', () => {
    messageStore.addUserMessage(SID, 'first prompt');
    messageStore.addUserMessage(SID, 'second prompt');

    // SDK replays second user message with a UUID
    messageStore.ingestEvent(SID, {
      type: 'user_message',
      text: 'second prompt',
      uuid: 'uuid-replay-1',
    });

    const msgs = messageStore.getMessages(SID);
    // Should stamp UUID on the last UUID-less user message (second)
    expect((msgs[1] as any).uuid).toBe('uuid-replay-1');
    // First should still have no UUID
    expect((msgs[0] as any).uuid).toBeUndefined();
  });

  it("gives each of two messages on their way its own, whichever main has first", () => {
    const sent = '<file path="a.txt" length="2">\nhi\n</file>\n\nfirst';
    messageStore.addUserMessage(SID, sent);
    messageStore.markSessionStopped(SID, { byUser: true });
    messageStore.addUserMessage(SID, 'second');
    messageStore.ingestEvent(SID, { type: 'user_message', text: sent, uuid: 'uuid-first' });
    messageStore.ingestEvent(SID, { type: 'user_message', text: 'second', uuid: 'uuid-second' });
    expect(messageStore.getMessages(SID)).toMatchObject([{ text: 'first', uuid: 'uuid-first' }, { text: 'second', uuid: 'uuid-second' }]);
  });

  it('stamps UUIDs in reverse order (findLastIndex) when replaying multiple', () => {
    messageStore.addUserMessage(SID, 'first');
    messageStore.addUserMessage(SID, 'second');

    // SDK replays — findLastIndex stamps the last UUID-less msg first (second)
    messageStore.ingestEvent(SID, {
      type: 'user_message',
      text: 'second',
      uuid: 'uuid-b',
    });

    // Now second has a UUID, first still doesn't — next replay stamps first
    messageStore.ingestEvent(SID, {
      type: 'user_message',
      text: 'first',
      uuid: 'uuid-a',
    });

    const msgs = messageStore.getMessages(SID);
    expect((msgs[0] as any).uuid).toBe('uuid-a');
    expect((msgs[1] as any).uuid).toBe('uuid-b');
  });

  it('pushes new user message when no UUID-less match exists', () => {
    // No existing messages — should push a new one
    messageStore.ingestEvent(SID, {
      type: 'user_message',
      text: 'replayed prompt',
      uuid: 'uuid-new',
    });

    const msgs = messageStore.getMessages(SID);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].kind).toBe('user');
    expect((msgs[0] as any).uuid).toBe('uuid-new');
  });

  it('shows a replayed message as it was displayed, with attached files split out of the text', () => {
    messageStore.replayEvents(SID, [
      { type: 'user_message', text: '<file path="notes.md">\nlong notes\n</file>\n<file path="src/a.ts">\nconst secret = 1;\n</file>\n\nfollow the notes for @src/a.ts', uuid: 'uuid-files' },
    ] as AgentEvent[]);

    const msgs = messageStore.getMessages(SID);
    expect(msgs).toHaveLength(1);
    const msg = msgs[0] as ChatUserMessage;
    expect(msg.text).toBe('follow the notes for @src/a.ts');
    // The @-referenced file stays a reference in the text, not an attachment.
    expect(msg.files).toEqual([{ path: 'notes.md', content: 'long notes' }]);
    expect(msg.uuid).toBe('uuid-files');
    expect(userMessageLabel(msg)).toBe('[notes.md] follow the notes for @src/a.ts');
  });

  it('shows the images a replayed message was sent with', () => {
    messageStore.replayEvents(SID, [
      { type: 'user_message', text: 'what is wrong here?', uuid: 'uuid-img', images: [{ file: 'a'.repeat(32) + '.png', name: 'shot.png' }] },
    ] as AgentEvent[]);

    const msg = messageStore.getMessages(SID)[0] as ChatUserMessage;
    expect(msg.text).toBe('what is wrong here?');
    expect(msg.images).toEqual([{ file: 'a'.repeat(32) + '.png', name: 'shot.png' }]);
    expect(userMessageLabel(msg)).toBe('[shot.png] what is wrong here?');
  });

  it('shows the other files a replayed message was sent with', () => {
    const files = [{ file: 'a'.repeat(32) + '.pdf', name: 'spec.pdf', mediaType: 'application/pdf', size: 1200 }];
    messageStore.replayEvents(SID, [
      { type: 'user_message', text: 'summarise', uuid: 'uuid-pdf', images: [{ file: 'b'.repeat(32) + '.png', name: 'shot.png' }], files },
    ] as AgentEvent[]);

    const msg = messageStore.getMessages(SID)[0] as ChatUserMessage;
    expect(msg.attachments).toEqual(files);
    expect(userMessageLabel(msg)).toBe('[shot.png, spec.pdf] summarise');
  });
});

describe('ingestEvent — rewind', () => {
  it('truncates messages after the rewind target', () => {
    // Build up a conversation with UUIDs
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: '1', text: 'first prompt', uuid: 'cp-1' },
      { kind: 'text', id: '2', text: 'response 1', uuid: 'r-1' },
      { kind: 'user', id: '3', text: 'second prompt', uuid: 'cp-2' },
      { kind: 'text', id: '4', text: 'response 2', uuid: 'r-2' },
      { kind: 'user', id: '5', text: 'third prompt', uuid: 'cp-3' },
      { kind: 'text', id: '6', text: 'response 3', uuid: 'r-3' },
    ] as any;

    messageStore.isRunning[SID] = true;
    messageStore.streamingText[SID] = 'partial';

    messageStore.ingestEvent(SID, {
      type: 'rewind',
      toMessageId: 'cp-2',
    });

    const msgs = messageStore.getMessages(SID);
    // Should keep messages before the rewind target (exclude it)
    expect(msgs).toHaveLength(2);
    expect(msgs[0].id).toBe('1');
    expect(msgs[1].id).toBe('2');
    // Rewind target text should be placed into draft
    expect(messageStore.getDraft(SID)).toBe('second prompt');
    // Should switch to activity tab
    expect(messageStore.getActiveTab(SID)).toBe('activity');
  });

  it('resets running state and streaming buffers', () => {
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: '1', text: 'prompt', uuid: 'cp-1' },
      { kind: 'text', id: '2', text: 'response', uuid: 'r-1' },
    ] as any;
    messageStore.isRunning[SID] = true;
    messageStore.streamingText[SID] = 'leftover';
    messageStore.streamingThinking[SID] = 'thinking...';

    messageStore.ingestEvent(SID, {
      type: 'rewind',
      toMessageId: 'cp-1',
    });

    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(messageStore.getStreamingText(SID)).toBe('');
    expect(messageStore.getStreamingThinking(SID)).toBe('');
  });

  it('filesOnly leaves messages, draft and running state untouched', () => {
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: '1', text: 'prompt', uuid: 'cp-1' },
      { kind: 'text', id: '2', text: 'response', uuid: 'r-1' },
    ] as any;
    messageStore.isRunning[SID] = true;
    messageStore.setDraft(SID, 'typing');

    messageStore.ingestEvent(SID, {
      type: 'rewind',
      toMessageId: 'cp-1',
      filesOnly: true,
    });

    expect(messageStore.getMessages(SID)).toHaveLength(2);
    expect(messageStore.getDraft(SID)).toBe('typing');
    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('does nothing when target UUID is not found', () => {
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: '1', text: 'prompt', uuid: 'cp-1' },
      { kind: 'text', id: '2', text: 'response', uuid: 'r-1' },
    ] as any;

    messageStore.ingestEvent(SID, {
      type: 'rewind',
      toMessageId: 'nonexistent-uuid',
    });

    // Messages should be unchanged (no truncation)
    expect(messageStore.getMessages(SID)).toHaveLength(2);
  });

  it('truncates correctly during replayEvents (uses replay buffer)', () => {
    // Simulate a rewind + continue scenario replayed on refresh:
    // user sends A, agent responds, user sends B, agent responds, rewind to A, user sends C
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'first', uuid: 'cp-1' },
      { type: 'assistant_text', text: 'response 1', uuid: 'r-1' },
      { type: 'result', subtype: 'success', totalCostUsd: 0, durationMs: 0, isError: false },
      { type: 'user_message', text: 'second', uuid: 'cp-2' },
      { type: 'assistant_text', text: 'response 2', uuid: 'r-2' },
      { type: 'result', subtype: 'success', totalCostUsd: 0, durationMs: 0, isError: false },
      { type: 'rewind', toMessageId: 'cp-1' },
      { type: 'user_message', text: 'third', uuid: 'cp-3' },
      { type: 'assistant_text', text: 'response 3', uuid: 'r-3' },
      { type: 'result', subtype: 'success', totalCostUsd: 0, durationMs: 0, isError: false },
    ] as AgentEvent[];

    messageStore.replayEvents(SID, events);
    const msgs = messageStore.getMessages(SID);

    // After rewind to cp-1, the first prompt is removed, then "third" is
    // added as the new prompt
    const userMsgs = msgs.filter((m) => m.kind === 'user');
    expect(userMsgs).toHaveLength(1);
    expect((userMsgs[0] as any).text).toBe('third');

    // "first", "second" and their responses should have been truncated by the rewind
    expect(msgs.find((m) => m.kind === 'user' && (m as any).text === 'first')).toBeUndefined();
    expect(msgs.find((m) => m.kind === 'user' && (m as any).text === 'second')).toBeUndefined();
  });

  it('asks a showing prompt box to take the rewound text live, but not on replay', () => {
    messageStore.promptInsertBySession = {};
    messageStore.replayEvents(SID, [
      { type: 'user_message', text: 'first', uuid: 'cp-1' },
      { type: 'rewind', toMessageId: 'cp-1' },
    ] as AgentEvent[]);
    expect(messageStore.getDraft(SID)).toBe('');
    expect(messageStore.promptInsertBySession[SID]).toBeUndefined();

    messageStore.ingestEvent(SID, { type: 'user_message', text: 'second', uuid: 'cp-2' });
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'cp-2' });
    expect(messageStore.getDraft(SID)).toBe('second');
    expect(messageStore.promptInsertBySession[SID]).toMatchObject({ text: 'second', replace: true });
  });
});

describe('needsInput', () => {
  const ask = (type: 'permission' | 'question', requestId: string) => type === 'permission'
    ? { type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: `t-${requestId}`, requestId } as AgentEvent
    : { type: 'permission_request', toolName: 'AskUserQuestion', toolInput: { questions: [] }, toolUseId: `t-${requestId}`, requestId, toolCategory: 'question' } as AgentEvent;

  it('follows the conversation as prompts arrive and are answered', () => {
    expect(messageStore.needsInput(SID)).toBe(false);
    messageStore.ingestEvent(SID, ask('permission', 'r1'));
    expect(messageStore.hasPendingPermission(SID)).toBe(true);
    expect(messageStore.needsInput(SID)).toBe(true);

    messageStore.ingestEvent(SID, { type: 'permission_resolved', requestId: 'r1', toolUseId: 't-r1', decision: 'allow' });
    expect(messageStore.hasPendingPermission(SID)).toBe(false);
    expect(messageStore.needsInput(SID)).toBe(false);

    messageStore.ingestEvent(SID, ask('question', 'q1'));
    expect(messageStore.hasPendingQuestion(SID)).toBe(true);
    expect(messageStore.hasPendingPermission(SID)).toBe(false);
    messageStore.resolveQuestion(SID, 'q1', 'yes');
    expect(messageStore.needsInput(SID)).toBe(false);
  });

  it('updates a derived value that reads it', () => {
    const seen: boolean[] = [];
    const stop = $effect.root(() => {
      $effect(() => { seen.push(messageStore.needsInput(SID)); });
    });
    flushSync();
    messageStore.ingestEvent(SID, ask('permission', 'r2'));
    flushSync();
    messageStore.ingestEvent(SID, { type: 'permission_resolved', requestId: 'r2', toolUseId: 't-r2', decision: 'deny' });
    flushSync();
    stop();
    expect(seen).toEqual([false, true, false]);
  });
});

describe('resolveQuestion', () => {
  it('answers the open question when an older one has the same id', () => {
    const q = { kind: 'question', toolUseId: 't', questions: [], requestId: 'perm_s_1' };
    messageStore.messagesBySession[SID] = [
      { ...q, id: 'old', resolved: true, response: 'blue' },
      { ...q, id: 'new', resolved: false },
    ] as any;

    messageStore.resolveQuestion(SID, 'perm_s_1', 'green');

    const [older, newer] = messageStore.getMessages(SID) as any[];
    expect(older.response).toBe('blue');
    expect(newer).toMatchObject({ resolved: true, response: 'green' });
  });
});

describe('an answer with files', () => {
  const asked = { type: 'permission_request', toolName: 'AskUserQuestion', toolInput: { questions: [] }, toolUseId: 't1', requestId: 'q1', toolCategory: 'question' } as AgentEvent;
  const resolved: AgentEvent = {
    type: 'permission_resolved', requestId: 'q1', toolUseId: 't1', decision: 'deny', message: 'this',
    images: [{ file: 'aa.png', name: 'shot.png' }], files: [{ file: 'bb.log', name: 'app.log', mediaType: 'text/plain', size: 3 }],
  };
  const question = () => messageStore.getMessages(SID).find((m) => m.kind === 'question');

  it('is sent with them, and shows the saved ones once main has them', () => {
    messageStore.ingestEvent(SID, asked);
    messageStore.resolveQuestion(SID, 'q1', 'this', undefined, [
      { type: 'image', name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' },
      { type: 'file', name: 'app.log', dataUrl: 'data:text/plain;base64,YWJj', mediaType: 'text/plain', size: 3 },
    ]);
    expect(mockGroveBench.respondToPermission).toHaveBeenLastCalledWith(SID, {
      requestId: 'q1', behavior: 'deny', message: 'this',
      images: [{ data: 'AAAA', mediaType: 'image/png', name: 'shot.png' }],
      files: [{ data: 'YWJj', mediaType: 'text/plain', name: 'app.log' }],
    });
    expect(question()).toMatchObject({ images: [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }], attachments: [{ name: 'app.log', size: 3 }] });
    messageStore.ingestEvent(SID, resolved);
    expect(question()).toMatchObject({ resolved: true, response: 'this', images: resolved.images, attachments: resolved.files });
  });

  it('says so when it never reached the agent', async () => {
    messageStore.ingestEvent(SID, asked);
    mockGroveBench.respondToPermission.mockResolvedValueOnce(false);
    messageStore.resolveQuestion(SID, 'q1', 'this');
    await vi.waitFor(() => expect(question()).toMatchObject({ resolved: true, response: 'this', unsent: true }));
  });

  it('drops the ones main could not save', () => {
    messageStore.ingestEvent(SID, asked);
    messageStore.resolveQuestion(SID, 'q1', 'this', undefined, [{ type: 'image', name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }]);
    messageStore.ingestEvent(SID, { ...resolved, images: undefined, files: undefined });
    expect(question()).toMatchObject({ response: 'this', images: undefined });
  });

  it('shows them when the thread is opened again', () => {
    messageStore.ingestEvent(SID, asked);
    messageStore.ingestEvent(SID, resolved);
    expect(question()).toMatchObject({ resolved: true, response: 'this', images: resolved.images, attachments: resolved.files });
  });
});

describe('getRewindPoints', () => {
  it('returns user messages that have UUIDs (most recent first)', () => {
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: '1', text: 'first prompt', uuid: 'cp-1' },
      { kind: 'text', id: '2', text: 'response 1', uuid: 'r-1' },
      { kind: 'user', id: '3', text: 'second prompt', uuid: 'cp-2' },
      { kind: 'text', id: '4', text: 'response 2', uuid: 'r-2' },
    ] as any;

    const points = messageStore.getRewindPoints(SID);
    expect(points).toHaveLength(2);
    // Most recent first (reversed)
    expect(points[0]).toEqual({ uuid: 'cp-2', text: 'second prompt', index: 2 });
    expect(points[1]).toEqual({ uuid: 'cp-1', text: 'first prompt', index: 0 });
  });

  it('excludes user messages without UUIDs', () => {
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: '1', text: 'no uuid' },
      { kind: 'user', id: '2', text: 'has uuid', uuid: 'cp-1' },
    ] as any;

    const points = messageStore.getRewindPoints(SID);
    expect(points).toHaveLength(1);
    expect(points[0].uuid).toBe('cp-1');
  });

  it('lists attachment names before the text, as the thread used to show them', () => {
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: '1', text: 'fix it', uuid: 'cp-1', files: [{ path: 'a.ts', content: 'x' }], images: [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AA' }] },
    ] as any;

    expect(messageStore.getRewindPoints(SID)[0].text).toBe('[a.ts, shot.png] fix it');
  });

  it('returns empty for unknown session', () => {
    expect(messageStore.getRewindPoints('unknown')).toEqual([]);
  });
});

describe('rewind dialog', () => {
  it('openRewindDialog sets dialog open state', () => {
    messageStore.openRewindDialog(SID);
    expect(messageStore.rewindDialogOpen[SID]).toBe(true);
  });

  it('closeRewindDialog clears dialog open state', () => {
    messageStore.rewindDialogOpen[SID] = true;
    messageStore.closeRewindDialog(SID);
    expect(messageStore.rewindDialogOpen[SID]).toBe(false);
  });

  it('openRewindDialog remembers the message it was opened on, until closed', () => {
    messageStore.openRewindDialog(SID, 'uuid-target');
    expect(messageStore.rewindDialogOpen[SID]).toBe(true);
    expect(messageStore.getRewindDialogTarget(SID)).toBe('uuid-target');

    messageStore.closeRewindDialog(SID);
    expect(messageStore.getRewindDialogTarget(SID)).toBeNull();

    // /rewind (no message) opens with no preselection
    messageStore.openRewindDialog(SID);
    expect(messageStore.getRewindDialogTarget(SID)).toBeNull();
  });
});

describe('sendCommand — /rewind', () => {
  it('opens rewind dialog instead of sending to SDK', () => {
    messageStore.sendCommand(SID, '/rewind');

    expect(messageStore.rewindDialogOpen[SID]).toBe(true);
    // Should NOT send /rewind to the SDK
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
  });
});

describe('executeRewind', () => {
  it('calls rewindSession on the API bridge', async () => {
    await messageStore.executeRewind(SID, 'cp-1');
    expect(mockGroveBench.rewindSession).toHaveBeenCalledWith(SID, 'cp-1', undefined);
  });

  describe('with messages queued', () => {
    const stopped = { type: 'result', subtype: 'error_during_execution', isError: true } as unknown as AgentEvent;
    const queued = () => messageStore.getQueue(SID).map((m) => m.displayText);
    const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });

    /** A turn at work on 'first', with one message queued behind it. */
    function midTurn() {
      messageStore.isReady[SID] = true;
      say('first');
      messageStore.ingestEvent(SID, { type: 'user_message', text: 'first', uuid: 'u1' });
      expect(say('follow-up')).toBe('queued');
      mockGroveBench.sendMessage.mockClear();
    }

    // Main stops the turn first, and its result comes before the rewind does.
    for (const filesOnly of [false, true]) {
      it(`holds them when it stops a turn (filesOnly: ${filesOnly})`, async () => {
        midTurn();
        mockGroveBench.rewindSession.mockImplementationOnce(async () => {
          messageStore.ingestEvent(SID, stopped);
          expect(messageStore.sendQueuedNow(SID, messageStore.getQueue(SID)[0].id)).toBe(false);
          messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'u1', ...(filesOnly ? { filesOnly } : {}) });
        });
        await messageStore.executeRewind(SID, 'u1', { filesOnly });
        expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
        expect(queued()).toEqual(['follow-up']);
        expect(messageStore.isQueuePaused(SID)).toBe(true);

        messageStore.resumeQueue(SID);
        expect(mockGroveBench.sendMessage).toHaveBeenCalledTimes(1);
        expect(queued()).toEqual([]);
      });
    }

    it('holds them when it stopped the turn and then failed', async () => {
      midTurn();
      mockGroveBench.rewindSession.mockImplementationOnce(async () => {
        messageStore.ingestEvent(SID, stopped);
        throw new Error("A merge started since then isn't finished.");
      });
      await expect(messageStore.executeRewind(SID, 'u1')).rejects.toThrow("isn't finished");
      expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
      expect(queued()).toEqual(['follow-up']);
      expect(messageStore.isQueuePaused(SID)).toBe(true);
    });

    it('sends one written while files were restored, once they are', async () => {
      messageStore.isReady[SID] = true;
      mockGroveBench.rewindSession.mockImplementationOnce(async () => {
        expect(say('meanwhile')).toBe('queued');
        expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
      });
      await messageStore.executeRewind(SID, 'u1', { filesOnly: true });
      expect(mockGroveBench.sendMessage).toHaveBeenCalledTimes(1);
      expect(queued()).toEqual([]);
    });
  });
});

describe('pagination — hasOlderEvents / olderEventCount', () => {
  it('returns false / 0 before setPagination is called', () => {
    expect(messageStore.hasOlderEvents(SID)).toBe(false);
    expect(messageStore.olderEventCount(SID)).toBe(0);
  });

  it('returns false when all events are loaded (loadedFromIndex === 0)', () => {
    messageStore.setPagination(SID, 50, 0);
    expect(messageStore.hasOlderEvents(SID)).toBe(false);
    expect(messageStore.olderEventCount(SID)).toBe(0);
  });

  it('returns true with correct count when older events exist', () => {
    messageStore.setPagination(SID, 500, 300);
    expect(messageStore.hasOlderEvents(SID)).toBe(true);
    expect(messageStore.olderEventCount(SID)).toBe(300);
  });
});

describe('source-event-index mapping (findMessageIdForEventIndex)', () => {
  it('maps an event index to the message it produced, handling merges', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'first', uuid: 'u1' },                                            // index 10
      { type: 'assistant_text', text: 'answer one', uuid: 'a1' },                                      // index 11
      { type: 'assistant_tool_use', toolName: 'Edit', toolInput: { file_path: '/a.ts' }, toolUseId: 't1', uuid: 'tu1' }, // 12
      { type: 'tool_result', toolUseId: 't1', content: 'done' },                                       // 13 (merges into tool_call)
    ] as AgentEvent[];
    messageStore.replayEvents(SID, events, undefined, 10);

    const msgs = messageStore.getMessages(SID);
    const userId = msgs.find((m) => m.kind === 'user')!.id;
    const textId = msgs.find((m) => m.kind === 'text')!.id;
    const toolId = msgs.find((m) => m.kind === 'tool_call')!.id;

    expect(messageStore.findMessageIdForEventIndex(SID, 10)).toBe(userId);
    expect(messageStore.findMessageIdForEventIndex(SID, 11)).toBe(textId);
    expect(messageStore.findMessageIdForEventIndex(SID, 12)).toBe(toolId);
    // tool_result (13) created no message — maps back to the tool_call (largest <= 13)
    expect(messageStore.findMessageIdForEventIndex(SID, 13)).toBe(toolId);
    // Nothing at/below 9
    expect(messageStore.findMessageIdForEventIndex(SID, 9)).toBeNull();
  });

  it('returns null for sessions with no stamped messages', () => {
    expect(messageStore.findMessageIdForEventIndex('unknown', 5)).toBeNull();
  });

  it('getEventIndexForMessageId returns the stamped index (inverse lookup)', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'first', uuid: 'u1' }, // 10
      { type: 'assistant_text', text: 'answer', uuid: 'a1' }, // 11
    ] as AgentEvent[];
    messageStore.replayEvents(SID, events, undefined, 10);

    const msgs = messageStore.getMessages(SID);
    const userId = msgs.find((m) => m.kind === 'user')!.id;
    const textId = msgs.find((m) => m.kind === 'text')!.id;

    expect(messageStore.getEventIndexForMessageId(SID, userId)).toBe(10);
    expect(messageStore.getEventIndexForMessageId(SID, textId)).toBe(11);
    // Unknown message id → null (e.g. live/unstamped message)
    expect(messageStore.getEventIndexForMessageId(SID, 'nope')).toBeNull();
    // Unknown session → null
    expect(messageStore.getEventIndexForMessageId('unknown', userId)).toBeNull();
  });
});

describe('pendingJumpBySession', () => {
  it('records and clears a bookmark jump request', () => {
    messageStore.requestJump(SID, { eventIndex: 5, uuid: 'u1', bookmarkId: 'b1' });
    expect(messageStore.pendingJumpBySession[SID]).toEqual({ eventIndex: 5, uuid: 'u1', bookmarkId: 'b1' });

    messageStore.clearJump(SID);
    expect(messageStore.pendingJumpBySession[SID]).toBeUndefined();
  });

  it('clearJump is a no-op when there is no pending request', () => {
    expect(() => messageStore.clearJump('no-such-session')).not.toThrow();
  });
});

describe('requestPromptInsert', () => {
  it('records the text and increments the nonce each call', () => {
    messageStore.requestPromptInsert(SID, 'first');
    const a = messageStore.promptInsertBySession[SID];
    expect(a.text).toBe('first');

    messageStore.requestPromptInsert(SID, 'second');
    const b = messageStore.promptInsertBySession[SID];
    expect(b.text).toBe('second');
    expect(b.nonce).toBe(a.nonce + 1);
  });
});

describe('pagination — loadOlderUntil', () => {
  it('loads older pages until the target index is covered', async () => {
    messageStore.setPagination(SID, 500, 300);
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({ events: [], totalCount: 500, startIndex: 100, turn: IDLE_TURN });

    await messageStore.loadOlderUntil(SID, 150);

    // 300 > 150 → one load → loadedFromIndex 100 (<= 150) → stop
    expect(messageStore.olderEventCount(SID)).toBe(100);
    expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(1);
  });

  it('loads multiple pages when needed', async () => {
    messageStore.setPagination(SID, 500, 400);
    mockGroveBench.getEventHistoryPage
      .mockResolvedValueOnce({ events: [], totalCount: 500, startIndex: 200, turn: IDLE_TURN })
      .mockResolvedValueOnce({ events: [], totalCount: 500, startIndex: 0, turn: IDLE_TURN });

    await messageStore.loadOlderUntil(SID, 50);

    expect(messageStore.olderEventCount(SID)).toBe(0);
    expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(2);
  });

  it('adds the pages of a jump to the thread together, and those read before one failed', async () => {
    const page = (startIndex: number, text: string): import('../../shared/types.js').EventHistoryPage => ({
      events: [{ type: 'assistant_text', text, uuid: text }], totalCount: 5000, startIndex, turn: IDLE_TURN,
    });
    const texts = () => messageStore.getMessages(SID).map((m) => (m as { text?: string }).text);
    messageStore.messagesBySession[SID] = [{ kind: 'text', id: 'm1', text: 'newest', uuid: 'a1' }];
    messageStore.setPagination(SID, 5000, 4000);
    let answer!: (p: import('../../shared/types.js').EventHistoryPage) => void;
    mockGroveBench.getEventHistoryPage
      .mockResolvedValueOnce(page(3000, 'later'))
      .mockImplementationOnce(() => new Promise((r) => { answer = r; }))
      .mockRejectedValueOnce(new Error('disk error'));

    const jump = messageStore.loadOlderUntil(SID, 1500);
    await vi.waitFor(() => expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(2));
    expect(texts()).toEqual(['newest']);
    answer(page(2000, 'earlier'));
    await expect(jump).rejects.toThrow('disk error');

    expect(texts()).toEqual(['earlier', 'later', 'newest']);
    expect(messageStore.olderEventCount(SID)).toBe(2000);
    expect(messageStore.isLoadingOlder(SID)).toBe(false);
  });

  it('brings answers that come during a jump to what it has read already', async () => {
    const page = (startIndex: number, events: import('../../shared/types.js').AgentEvent[]): import('../../shared/types.js').EventHistoryPage => ({
      events, totalCount: 5000, startIndex, turn: { ...IDLE_TURN, pendingPromptIds: ['r1', 'e1'] },
    });
    const asks: import('../../shared/types.js').AgentEvent[] = [
      { type: 'assistant_tool_use', toolName: 'Read', toolInput: {}, toolUseId: 't0', uuid: 'a0' },
      { type: 'assistant_tool_use', toolName: 'Bash', toolInput: {}, toolUseId: 't1', uuid: 'a1' },
      { type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: 't1', requestId: 'r1' },
      { type: 'elicitation_request', requestId: 'e1', request: { serverName: 'srv', message: 'Which one?', mode: 'form', requestedSchema: { type: 'object' } } },
    ];
    messageStore.setIsRunning(SID, true);
    messageStore.messagesBySession[SID] = [{ kind: 'text', id: 'm1', text: 'newest', uuid: 'a9' }];
    messageStore.setPagination(SID, 5000, 4000);
    let answer!: (p: import('../../shared/types.js').EventHistoryPage) => void;
    let fail!: (e: Error) => void;
    mockGroveBench.getEventHistoryPage
      .mockResolvedValueOnce(page(3000, asks))
      .mockImplementationOnce(() => new Promise((r) => { answer = r; }))
      .mockImplementationOnce(() => new Promise((_, r) => { fail = r; }));

    const jump = messageStore.loadOlderUntil(SID, 1500);
    await vi.waitFor(() => expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(2));
    messageStore.ingestEvent(SID, { type: 'tool_result', toolUseId: 't0', content: 'the file' });
    messageStore.ingestEvent(SID, { type: 'permission_resolved', toolUseId: 't1', requestId: 'r1', decision: 'allow' });
    // An older call with the same id isn't the one it is for.
    answer(page(2000, [{ type: 'assistant_tool_use', toolName: 'Read', toolInput: {}, toolUseId: 't0', uuid: 'b0' }]));
    await vi.waitFor(() => expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(3));
    messageStore.ingestEvent(SID, { type: 'elicitation_resolved', requestId: 'e1', action: 'accept' });
    fail(new Error('disk error'));
    await expect(jump).rejects.toThrow('disk error');

    const msgs = messageStore.getMessages(SID) as unknown as Record<string, unknown>[];
    expect(msgs.filter((m) => m.toolUseId === 't0').map((m) => m.result)).toEqual([undefined, 'the file']);
    expect(msgs.find((m) => m.kind === 'permission')).toMatchObject({ resolved: true, decision: 'allow' });
    expect(msgs.find((m) => m.kind === 'elicitation')).toMatchObject({ resolved: true });
  });

  it('does nothing when the target is already loaded', async () => {
    messageStore.setPagination(SID, 500, 100);
    await messageStore.loadOlderUntil(SID, 100);
    expect(mockGroveBench.getEventHistoryPage).not.toHaveBeenCalled();
  });
});

describe('pagination — a page already loading', () => {
  type Page = import('../../shared/types.js').EventHistoryPage;

  it('makes a second caller wait for it, not read it again', async () => {
    messageStore.setPagination(SID, 500, 300);
    let answer!: (page: Page) => void;
    mockGroveBench.getEventHistoryPage.mockImplementationOnce(() => new Promise<Page>((r) => { answer = r; }));
    const first = messageStore.loadOlderEvents(SID);
    let secondDone = false;
    const second = messageStore.loadOlderEvents(SID).then(() => { secondDone = true; });
    await Promise.resolve();
    expect(secondDone).toBe(false);

    answer({ events: [], totalCount: 500, startIndex: 100, turn: IDLE_TURN });
    await Promise.all([first, second]);

    expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(1);
    expect(messageStore.olderEventCount(SID)).toBe(100);
  });

  it('lets loadOlderUntil page on past it (a jump while the chat reads on)', async () => {
    messageStore.setPagination(SID, 500, 400);
    let answer!: (page: Page) => void;
    mockGroveBench.getEventHistoryPage
      .mockImplementationOnce(() => new Promise<Page>((r) => { answer = r; }))
      .mockResolvedValueOnce({ events: [], totalCount: 500, startIndex: 0, turn: IDLE_TURN });
    const reading = messageStore.loadOlderEvents(SID);

    const jump = messageStore.loadOlderUntil(SID, 50);
    answer({ events: [], totalCount: 500, startIndex: 200, turn: IDLE_TURN });
    await Promise.all([reading, jump]);

    expect(messageStore.olderEventCount(SID)).toBe(0);
    expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(2);
  });
});

describe('pagination — loadOlderUntilShown', () => {
  const toolPage = (startIndex: number) => ({
    events: [
      { type: 'assistant_tool_use', toolName: 'Read', toolInput: { file_path: 'a.ts' }, toolUseId: `tu${startIndex}`, uuid: `a${startIndex}` },
      { type: 'tool_result', toolUseId: `tu${startIndex}`, content: 'ok' },
    ] as AgentEvent[],
    totalCount: 1000, startIndex, turn: IDLE_TURN,
  });

  it('reads back until the thread shows something in its view', async () => {
    messageStore.setPagination(SID, 1000, 800);
    mockGroveBench.getEventHistoryPage
      .mockResolvedValueOnce(toolPage(600))
      .mockResolvedValueOnce({ events: [{ type: 'assistant_text', text: 'Done', uuid: 'a-done' }], totalCount: 1000, startIndex: 400, turn: IDLE_TURN });

    await messageStore.loadOlderUntilShown(SID, 'focus', 2000);

    expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(2);
    expect(messageStore.getMessages(SID).some((m) => m.kind === 'text' && m.text === 'Done')).toBe(true);
    expect(messageStore.olderEventCount(SID)).toBe(400);
  });

  it('reads no more than it is given', async () => {
    messageStore.setPagination(SID, 1000, 800);
    mockGroveBench.getEventHistoryPage
      .mockResolvedValueOnce(toolPage(600))
      .mockResolvedValueOnce(toolPage(400));

    // A third read would get the mock's empty history and load to 0.
    await messageStore.loadOlderUntilShown(SID, 'focus', 400);

    expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(2);
    expect(messageStore.olderEventCount(SID)).toBe(400);
  });

  it('reads nothing when the thread already shows something', async () => {
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 'm1', text: 'Done', uuid: 'a1' }] };
    messageStore.setPagination(SID, 1000, 800);

    await messageStore.loadOlderUntilShown(SID, 'focus', 2000);

    expect(mockGroveBench.getEventHistoryPage).not.toHaveBeenCalled();
  });

  it("doesn't count a subagent's messages as the thread's", async () => {
    messageStore.setPagination(SID, 1000, 800);
    mockGroveBench.getEventHistoryPage
      .mockResolvedValueOnce({ events: [{ type: 'assistant_text', text: 'sub', uuid: 's1', parentToolUseId: 'task1' }], totalCount: 1000, startIndex: 600, turn: IDLE_TURN })
      .mockResolvedValueOnce({ events: [{ type: 'assistant_text', text: 'Done', uuid: 'a-done' }], totalCount: 1000, startIndex: 400, turn: IDLE_TURN });

    await messageStore.loadOlderUntilShown(SID, 'focus', 2000);

    expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalledTimes(2);
  });
});

describe('pagination — loadOlderEvents', () => {
  it('updates loadedFromIndex after loading older events', async () => {
    // Set pagination indicating 300 older events remain
    messageStore.setPagination(SID, 500, 300);
    expect(messageStore.hasOlderEvents(SID)).toBe(true);
    expect(messageStore.olderEventCount(SID)).toBe(300);

    // Mock the IPC to return a page that starts at index 100
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({
      events: [],
      totalCount: 500,
      startIndex: 100,
      turn: IDLE_TURN,
    });

    await messageStore.loadOlderEvents(SID, 200);

    // loadedFromIndex updated from 300 → 100
    expect(messageStore.hasOlderEvents(SID)).toBe(true);
    expect(messageStore.olderEventCount(SID)).toBe(100);
    expect(messageStore.isLoadingOlder(SID)).toBe(false);
  });

  it('knows how a subagent ended whose call is in an older page than its end', async () => {
    messageStore.replayEvents(SID, [{ type: 'task_notification', taskId: 'bg', taskStatus: 'failed', summary: 'x', outputFile: '' }]);
    messageStore.setPagination(SID, 4, 3);
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({
      events: [
        { type: 'assistant_tool_use', toolName: 'Agent', toolInput: {}, toolUseId: 'tu-agent', uuid: 'a1' },
        { type: 'task_started', taskId: 'bg', toolUseId: 'tu-agent', description: 'Find it', taskType: 'local_agent' },
        { type: 'tool_result', toolUseId: 'tu-agent', content: 'launched' },
      ],
      totalCount: 4, startIndex: 0, turn: IDLE_TURN,
    });
    await messageStore.loadOlderEvents(SID);
    expect(backgroundTaskStore.endOf(SID, 'tu-agent', true)).toBe('failed');
  });

  it('sets hasOlderEvents to false when all events are loaded', async () => {
    messageStore.setPagination(SID, 100, 50);

    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({
      events: [],
      totalCount: 100,
      startIndex: 0,
      turn: IDLE_TURN,
    });

    await messageStore.loadOlderEvents(SID, 200);

    expect(messageStore.hasOlderEvents(SID)).toBe(false);
    expect(messageStore.olderEventCount(SID)).toBe(0);
  });

  it('is a no-op when loadedFromIndex is already 0', async () => {
    messageStore.setPagination(SID, 50, 0);
    await messageStore.loadOlderEvents(SID);
    expect(mockGroveBench.getEventHistoryPage).not.toHaveBeenCalled();
  });

  it('is a no-op when already loading', async () => {
    messageStore.setPagination(SID, 500, 300);
    // Manually set loading state
    messageStore.paginationBySession[SID] = { totalCount: 500, loadedFromIndex: 300, loading: true };
    await messageStore.loadOlderEvents(SID);
    expect(mockGroveBench.getEventHistoryPage).not.toHaveBeenCalled();
  });

  it('clears loading flag on error', async () => {
    messageStore.setPagination(SID, 500, 300);
    mockGroveBench.getEventHistoryPage.mockRejectedValueOnce(new Error('fail'));

    await messageStore.loadOlderEvents(SID).catch(() => {});

    expect(messageStore.isLoadingOlder(SID)).toBe(false);
  });
});


describe('destroySession', () => {
  it('unsubscribes, cancels timers, and deletes all per-session state', async () => {
    // Seed a subscription and some per-session state
    messageStore.subscribe(SID);
    messageStore.messagesBySession[SID] = [{ kind: 'system', id: 'm1', text: 'hi' }] as any;
    messageStore.modelBySession[SID] = 'claude-opus-4-8';
    messageStore.usageBySession[SID] = { inputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 };
    messageStore.setPagination(SID, 10, 5);

    messageStore.destroySession(SID);

    expect(mockGroveBench.offAgentEvent).toHaveBeenCalledWith(SID);
    expect(messageStore.getMessages(SID)).toEqual([]);
    expect(messageStore.getModel(SID)).toBe('');
    expect(messageStore.usageBySession[SID]).toBeUndefined();
    expect(messageStore.paginationBySession[SID]).toBeUndefined();
    // hasOlderEvents should be false again after teardown
    expect(messageStore.hasOlderEvents(SID)).toBe(false);
  });

  it('allows a fresh subscribe after destroy (cleanup cleared the guard)', () => {
    messageStore.subscribe(SID);
    messageStore.destroySession(SID);
    messageStore.subscribe(SID);
    // onAgentEvent called twice: once per subscribe, proving the guard was cleared
    expect(mockGroveBench.onAgentEvent).toHaveBeenCalledTimes(2);
  });
});

describe('outgoing message queue', () => {
  const result: AgentEvent = { type: 'result', subtype: 'success', isError: false };
  const init: AgentEvent = { type: 'system_init', sessionId: 'p', model: 'm', tools: [] };

  it('sends immediately when the session is idle', () => {
    const outcome = messageStore.submitMessage(SID, { displayText: 'hi', outgoing: 'hi' });

    expect(outcome).toBe('sent');
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'hi', undefined, undefined, SENT);
    expect(messageStore.getQueue(SID)).toEqual([]);
    expect(messageStore.getIsRunning(SID)).toBe(true);
    expect(messageStore.getMessages(SID).map((m) => m.kind)).toEqual(['user']);
  });

  it('shows attached files as files and images as images, and sends the images', () => {
    const images = [{ data: 'iVBOR', mediaType: 'image/png' as const, name: 'shot.png' }];
    messageStore.submitMessage(SID, {
      displayText: '[notes.md, shot.png] look at this',
      outgoing: '<file path="notes.md" length="5">\nnotes\n</file>\n\nlook at this',
      images,
    });

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, '<file path="notes.md" length="5">\nnotes\n</file>\n\nlook at this', images, undefined, SENT);
    const msg = messageStore.getMessages(SID)[0] as ChatUserMessage;
    expect(msg.text).toBe('look at this');
    expect(msg.files).toEqual([{ path: 'notes.md', content: 'notes' }]);
    expect(msg.images).toEqual([{ name: 'shot.png', dataUrl: 'data:image/png;base64,iVBOR' }]);
  });

  it('sends attached files and shows them by name until main saves them', () => {
    const files = [{ data: 'JVBERg==', mediaType: 'application/pdf', name: 'spec.pdf' }];
    messageStore.submitMessage(SID, { displayText: '[spec.pdf] summarise', outgoing: 'summarise', files });

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'summarise', undefined, files, SENT);
    const msg = messageStore.getMessages(SID)[0] as ChatUserMessage;
    expect(msg.text).toBe('summarise');
    expect(msg.attachments).toEqual([{ name: 'spec.pdf', mediaType: 'application/pdf', size: 4 }]);
  });

  describe('a reply typed with a no the agent gets without it (submitReply)', () => {
    const texts = () => messageStore.getMessages(SID).filter((m) => m.kind === 'user').map((m) => m.text);

    it('goes once the turn ends, ahead of the queue, and shows once', () => {
      messageStore.submitMessage(SID, { displayText: 'plan it', outgoing: 'plan it' });
      messageStore.submitMessage(SID, { displayText: 'later', outgoing: 'later' });
      messageStore.submitReply(SID, 'Use Postgres');
      // The agent asks again before its turn ends.
      messageStore.submitReply(SID, 'And no ORM');
      expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['Use Postgres', 'And no ORM', 'later']);
      expect(mockGroveBench.sendMessage).toHaveBeenCalledTimes(1);

      messageStore.ingestEvent(SID, result);
      expect(mockGroveBench.sendMessage).toHaveBeenLastCalledWith(SID, 'Use Postgres', undefined, undefined, { uuid: expect.any(String) });
      messageStore.ingestEvent(SID, { type: 'user_message', text: 'Use Postgres', uuid: 'u2' });
      expect(texts()).toEqual(['plan it', 'Use Postgres']);
      messageStore.ingestEvent(SID, result);
      messageStore.ingestEvent(SID, result);
      expect(texts()).toEqual(['plan it', 'Use Postgres', 'And no ORM', 'later']);
      expect(mockGroveBench.sendMessage).toHaveBeenCalledTimes(4);
    });

    it('goes at once when the agent ended its turn on the no', () => {
      messageStore.submitReply(SID, 'Use Postgres');
      expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'Use Postgres', undefined, undefined, { uuid: expect.any(String) });
      expect(messageStore.getQueue(SID)).toEqual([]);
    });

    it('goes from a paused queue, which stays paused for the rest', () => {
      messageStore.submitMessage(SID, { displayText: 'one', outgoing: 'one' });
      messageStore.submitMessage(SID, { displayText: 'held', outgoing: 'held' });
      messageStore.pauseQueue(SID);
      messageStore.submitReply(SID, 'Use Postgres');
      messageStore.ingestEvent(SID, result);
      messageStore.ingestEvent(SID, result);
      expect(texts()).toEqual(['one', 'Use Postgres']);
      expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['held']);
      expect(messageStore.isQueuePaused(SID)).toBe(true);
    });

    it('waits for Resume once the queue is paused after it', () => {
      messageStore.submitMessage(SID, { displayText: 'one', outgoing: 'one' });
      messageStore.submitReply(SID, 'Use Postgres');
      messageStore.pauseQueue(SID);
      messageStore.ingestEvent(SID, result);
      expect(texts()).toEqual(['one']);
      messageStore.resumeQueue(SID);
      expect(texts()).toEqual(['one', 'Use Postgres']);
    });
  });

  describe('a message the app wrote (submitAbout)', () => {
    it('goes once all it is about was dealt with, unless the user has changed it', () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitAbout(SID, 'one', ['a']);
      messageStore.submitAbout(SID, 'two', ['a']);
      messageStore.submitAbout(SID, 'both', ['a', 'b']);
      messageStore.submitMessage(SID, { displayText: 'mine', outgoing: 'mine' });
      const two = messageStore.getQueue(SID)[1].id;
      messageStore.editQueuedMessage(SID, two);
      messageStore.removeQueuedAbout(SID, new Set(['a']));
      expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['two', 'both', 'mine']);
      messageStore.submitMessage(SID, { displayText: 'two, and the tests', outgoing: 'two, and the tests', typed: { text: 'two, and the tests', attachments: [] } });
      messageStore.removeQueuedAbout(SID, new Set(['a']));
      expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['two, and the tests', 'both', 'mine']);
    });

    const told: string[][] = [];
    beforeEach(() => { told.length = 0; messageStore.setAboutListener((about) => told.push([...about])); });
    afterEach(() => messageStore.setAboutListener(() => {}));

    it('goes at once when the agent is free, and is what it works on until the turn ends', () => {
      expect(messageStore.submitAbout(SID, 'fix it', ['fix'])).toBe('sent');
      expect(messageStore.aboutState(SID, 'fix')).toBe('working');
      expect(told).toEqual([['fix']]);
      messageStore.ingestEvent(SID, result);
      expect(messageStore.aboutState(SID, 'fix')).toBeNull();
      // Nor is one the agent starts itself, as a background task ends.
      messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'The build is done', uuid: 'later' });
      expect(messageStore.getIsRunning(SID)).toBe(true);
      expect(messageStore.aboutState(SID, 'fix')).toBeNull();
      messageStore.ingestEvent(SID, result);
      // A turn of your own next isn't about it.
      messageStore.submitMessage(SID, { displayText: 'hi', outgoing: 'hi' });
      expect(messageStore.aboutState(SID, 'fix')).toBeNull();
    });

    it('says when it was not delivered, after the end of the turn it never started', () => {
      messageStore.setAboutListener((about, how) => told.push([how, ...about]));
      messageStore.submitAbout(SID, 'fix it', ['fix']);
      messageStore.ingestEvent(SID, { type: 'process_exit' });
      messageStore.ingestEvent(SID, { type: 'error', message: 'Message not delivered', undelivered: true });
      messageStore.ingestEvent(SID, { type: 'process_exit' });
      expect(told).toEqual([['sent', 'fix'], ['undelivered', 'fix']]);
    });

    it('waits in the queue while it works, and keeps what it is about when merged', () => {
      messageStore.setIsRunning(SID, true);
      expect(messageStore.submitAbout(SID, 'one', ['a'])).toBe('queued');
      messageStore.submitAbout(SID, 'two', ['b']);
      expect(messageStore.aboutState(SID, 'a')).toBe('queued');
      expect(told).toEqual([]);

      expect(messageStore.mergeQueue(SID)).toBe(true);
      messageStore.ingestEvent(SID, result);
      expect([messageStore.aboutState(SID, 'a'), messageStore.aboutState(SID, 'b')]).toEqual(['working', 'working']);
      expect(told).toEqual([['a', 'b']]);
    });

    it('is asked about no more once taken out of the queue', () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitAbout(SID, 'one', ['a']);
      messageStore.removeQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
      expect(messageStore.aboutState(SID, 'a')).toBeNull();
      expect(told).toEqual([]);
    });
  });

  it('queues (and does not send) while a turn is running', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    mockGroveBench.sendMessage.mockClear();

    const outcome = messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second <full>' });

    expect(outcome).toBe('queued');
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    expect(messageStore.getQueue(SID)).toHaveLength(1);
    expect(messageStore.getQueue(SID)[0]).toMatchObject({ displayText: 'second', outgoing: 'second <full>' });
    // Not shown in the thread until it is actually sent
    expect(messageStore.getMessages(SID).map((m) => (m as any).text)).toEqual(['first']);
    expect(messageStore.canSendNow(SID)).toBe(false);
  });

  it('sends queued prompts one per turn, in order, when results arrive', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second' });
    messageStore.submitMessage(SID, { displayText: 'third', outgoing: 'third', images: [{ data: 'x', mediaType: 'image/png', name: 'a.png' }] });
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, result);

    expect(mockGroveBench.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockGroveBench.sendMessage).toHaveBeenLastCalledWith(SID, 'second', undefined, undefined, SENT);
    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['third']);
    // The new turn is running again, so the third waits
    expect(messageStore.getIsRunning(SID)).toBe(true);

    messageStore.ingestEvent(SID, result);

    expect(mockGroveBench.sendMessage).toHaveBeenCalledTimes(2);
    expect(mockGroveBench.sendMessage).toHaveBeenLastCalledWith(SID, 'third', [{ data: 'x', mediaType: 'image/png', name: 'a.png' }], undefined, SENT);
    expect(messageStore.getQueue(SID)).toEqual([]);

    const userTexts = messageStore.getMessages(SID).filter((m) => m.kind === 'user').map((m) => (m as any).text);
    expect(userTexts).toEqual(['first', 'second', 'third']);
  });

  it('sends the next queued prompt when a restarted query connects idle', () => {
    // Session is "running" (e.g. connecting after a stop/restart) with a queued item
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'later', outgoing: 'later' });
    messageStore.setIsRunning(SID, false);
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, init);

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'later', undefined, undefined, SENT);
    expect(messageStore.getQueue(SID)).toEqual([]);
  });

  it('does not flush on system_init while a submitted prompt is still awaiting its response', () => {
    // First prompt goes straight to main (fresh session, not yet connected)
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second' });
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, init);

    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    expect(messageStore.getQueue(SID)).toHaveLength(1);
    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('never flushes from replayed history', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'q', outgoing: 'q' });
    mockGroveBench.sendMessage.mockClear();

    messageStore.replayEvents(SID, [init, result]);

    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    expect(messageStore.getQueue(SID)).toHaveLength(1);
  });

  it('removes a single queued item', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.submitMessage(SID, { displayText: 'b', outgoing: 'b' });
    const [a] = messageStore.getQueue(SID);

    messageStore.removeQueuedMessage(SID, a.id);

    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['b']);
    mockGroveBench.sendMessage.mockClear();
    messageStore.ingestEvent(SID, result);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'b', undefined, undefined, SENT);
  });

  it('clearQueue drops everything so nothing is sent after the turn', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.submitMessage(SID, { displayText: 'b', outgoing: 'b' });

    messageStore.clearQueue(SID);
    mockGroveBench.sendMessage.mockClear();
    messageStore.ingestEvent(SID, result);

    expect(messageStore.getQueue(SID)).toEqual([]);
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
  });

  it('editQueuedMessage opens the message in the box and keeps it in its place', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'fix it', outgoing: 'fix it' });
    const [item] = messageStore.getQueue(SID);

    expect(messageStore.editQueuedMessage(SID, item.id)).toBe(true);

    expect(messageStore.getQueue(SID)).toHaveLength(1);
    expect(messageStore.getQueuedEdit(SID)).toEqual({ id: item.id, position: 1 });
    expect(messageStore.promptInsertBySession[SID]).toMatchObject({ text: 'fix it', replace: true, replaceAttachments: true });
    expect(messageStore.editQueuedMessage(SID, 'nope')).toBe(false);
  });

  it('saving an edit replaces the message in its place and puts the draft back', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.submitMessage(SID, { displayText: 'b', outgoing: 'b' });
    messageStore.setDraft(SID, 'half typed');
    const [a] = messageStore.getQueue(SID);
    messageStore.editQueuedMessage(SID, a.id);

    expect(messageStore.submitMessage(SID, { displayText: 'a2', outgoing: 'a2' })).toBe('queued');

    expect(messageStore.getQueue(SID).map((m) => [m.id, m.outgoing])).toEqual([[a.id, 'a2'], [expect.any(String), 'b']]);
    expect(messageStore.getQueuedEdit(SID)).toBeNull();
    expect(messageStore.getDraft(SID)).toBe('half typed');
  });

  it('/plan typed over a queued message switches the mode and leaves the message as it was', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.setDraft(SID, 'mine');
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);

    expect(messageStore.submitCommand(SID, '/plan')).toBe('sent');

    expect(messageStore.getMode(SID)).toBe('plan');
    expect(messageStore.getQueuedEdit(SID)).toBeNull();
    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['a']);
    expect(messageStore.getDraft(SID)).toBe('mine');
  });

  it('cancelling an edit leaves the message as it was and puts the draft back', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.setDraft(SID, 'mine');
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    messageStore.setDraft(SID, 'a changed');

    messageStore.cancelQueuedEdit(SID);

    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['a']);
    expect(messageStore.getDraft(SID)).toBe('mine');
  });

  it('holds the message being edited, and the ones behind it, when the turn ends', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.submitMessage(SID, { displayText: 'b', outgoing: 'b' });
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, result);
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();

    messageStore.submitMessage(SID, { displayText: 'a2', outgoing: 'a2' });
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'a2', undefined, undefined, SENT);
  });

  it('Undo brings back a removed message in its place, after one already sent is gone', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.submitMessage(SID, { displayText: 'b', outgoing: 'b' });
    messageStore.submitMessage(SID, { displayText: 'c', outgoing: 'c' });
    messageStore.removeQueuedMessage(SID, messageStore.getQueue(SID)[1].id);
    expect(messageStore.getQueueUndo(SID)?.label).toBe('Message removed.');

    // The turn ends: a goes, so Undo mustn't bring it back.
    messageStore.ingestEvent(SID, result);
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'd', outgoing: 'd' });
    messageStore.undoQueueChange(SID);

    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['b', 'c', 'd']);
    expect(messageStore.getQueueUndo(SID)).toBeNull();
  });

  it('Undo is offered for five seconds', () => {
    vi.useFakeTimers();
    try {
      messageStore.setIsRunning(SID, true);
      messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
      messageStore.clearQueue(SID);
      vi.advanceTimersByTime(4_999);
      expect(messageStore.getQueueUndo(SID)?.label).toBe('Queue cleared.');
      vi.advanceTimersByTime(1);
      expect(messageStore.getQueueUndo(SID)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('mergeQueue joins messages and their attachments, and Undo splits them again', () => {
    messageStore.setIsRunning(SID, true);
    const img = { data: 'AAAA', mediaType: 'image/png' as const, name: 'a.png' };
    messageStore.submitMessage(SID, { displayText: 'one', outgoing: 'one', images: [img] });
    messageStore.submitMessage(SID, { displayText: 'two', outgoing: 'two' });

    expect(messageStore.mergeQueue(SID)).toBe(true);
    const [merged] = messageStore.getQueue(SID);
    expect(merged).toMatchObject({ outgoing: 'one\n\ntwo', displayText: 'one\n\ntwo', images: [img] });

    messageStore.undoQueueChange(SID);
    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['one', 'two']);
  });

  it("won't merge a queue holding a command", () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'one', outgoing: 'one' });
    messageStore.submitCommand(SID, '/compact');

    expect(messageStore.queueMergeBlocker(SID)).toMatch(/Commands/);
    expect(messageStore.mergeQueue(SID)).toBe(false);
  });

  it('moveQueuedMessage changes the order and stops at the ends', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.submitMessage(SID, { displayText: 'b', outgoing: 'b' });
    const [a] = messageStore.getQueue(SID);

    messageStore.moveQueuedMessage(SID, a.id, -1);
    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['a', 'b']);
    messageStore.moveQueuedMessage(SID, a.id, 1);
    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['b', 'a']);
  });

  describe('steering', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('holds a steer for the take-back window, then sends it with its uuid', async () => {
      messageStore.setIsRunning(SID, true);
      expect(messageStore.submitSteer(SID, { displayText: 'use date-fns', outgoing: 'use date-fns' })).toBe('steering');
      const [steer] = messageStore.getSteers(SID);
      expect(steer.phase).toBe('holding');

      await vi.advanceTimersByTimeAsync(TAKE_BACK_MS - 1);
      expect(mockGroveBench.steerMessage).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(mockGroveBench.steerMessage).toHaveBeenCalledWith(SID, 'use date-fns', steer.id);
      expect(messageStore.getSteers(SID)).toEqual([{ ...steer, phase: 'sent' }]);
      expect(messageStore.getMessages(SID)).toEqual([]);
    });

    it('Take back puts it in the box and never sends it', async () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitSteer(SID, { displayText: 'oops', outgoing: 'oops', typed: { text: 'oops', attachments: [] } });

      expect(messageStore.takeBackSteer(SID, messageStore.getSteers(SID)[0].id)).toBe(true);
      await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);

      expect(mockGroveBench.steerMessage).not.toHaveBeenCalled();
      expect(messageStore.getSteers(SID)).toEqual([]);
      expect(messageStore.getDraft(SID)).toBe('oops');
    });

    it('a steer the turn ended without goes next, as a queued message', async () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitSteer(SID, { displayText: 'late', outgoing: 'late' });
      mockGroveBench.sendMessage.mockClear();

      messageStore.ingestEvent(SID, result);

      expect(messageStore.getSteers(SID)).toEqual([]);
      expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'late', undefined, undefined, SENT);
    });

    it('queues it when main says no turn is running to take it', async () => {
      mockGroveBench.steerMessage.mockResolvedValueOnce('not-running');
      messageStore.setIsRunning(SID, true);
      messageStore.submitSteer(SID, { displayText: 'x', outgoing: 'x' });

      await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);

      expect(messageStore.getSteers(SID)).toEqual([]);
      expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['x']);
    });

    it('shows a steer in the thread only once the agent reads it, marked as a steer', async () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitSteer(SID, { displayText: 'use date-fns', outgoing: 'use date-fns' });
      await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
      const { id } = messageStore.getSteers(SID)[0];

      messageStore.ingestEvent(SID, { type: 'user_message', text: 'use date-fns', uuid: id, at: 1, steer: true });

      expect(messageStore.getSteers(SID)).toEqual([]);
      expect(messageStore.getMessages(SID)).toEqual([expect.objectContaining({ kind: 'user', text: 'use date-fns', uuid: id, steer: true })]);
    });

    it('a steer read is never stamped onto a prompt still waiting for its own uuid', () => {
      messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
      messageStore.ingestEvent(SID, { type: 'user_message', text: 'steer', uuid: 's1', steer: true });

      const users = messageStore.getMessages(SID).filter((m): m is ChatUserMessage => m.kind === 'user');
      expect(users.map((m) => [m.text, m.uuid])).toEqual([['first', undefined], ['steer', 's1']]);
    });

    it('Stop puts unread steers on top of the paused queue, marked not read', async () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitMessage(SID, { displayText: 'later', outgoing: 'later' });
      messageStore.submitSteer(SID, { displayText: 'sent one', outgoing: 'sent one' });
      await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
      const { id } = messageStore.getSteers(SID)[0];
      messageStore.submitSteer(SID, { displayText: 'held one', outgoing: 'held one' });

      messageStore.markSessionStopped(SID, { byUser: true });
      messageStore.ingestEvent(SID, { type: 'steer_returned', steers: [{ uuid: id, text: 'sent one' }], stopped: true });

      expect(messageStore.getSteers(SID)).toEqual([]);
      expect(messageStore.getQueue(SID).map((m) => [m.outgoing, m.notRead ?? false])).toEqual([
        ['sent one', true], ['held one', false], ['later', false],
      ]);
      expect(messageStore.isQueuePaused(SID)).toBe(true);
    });

    it('puts a steer not read by the time the agent has gone in the paused queue, once', async () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitMessage(SID, { displayText: 'later', outgoing: 'later' });
      messageStore.submitSteer(SID, { displayText: 'read', outgoing: 'read' });
      messageStore.submitSteer(SID, { displayText: 'not read', outgoing: 'not read' });
      await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
      const [read, unread] = messageStore.getSteers(SID);
      let answer!: (outcome: 'not-running') => void;
      mockGroveBench.steerMessage.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
      messageStore.submitSteer(SID, { displayText: 'on its way', outgoing: 'on its way' });
      await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
      messageStore.submitSteer(SID, { displayText: 'held', outgoing: 'held' });
      messageStore.ingestEvent(SID, { type: 'user_message', text: 'read', uuid: read.id, steer: true });

      // Closing unsubscribes the thread, so main's steer_returned isn't heard.
      messageStore.markSessionStopped(SID, { agentGone: true });
      const queue = () => messageStore.getQueue(SID).map((m) => m.outgoing);
      const all = ['not read', 'on its way', 'held', 'later'];
      expect(queue()).toEqual(all);
      expect(messageStore.getSteers(SID)).toEqual([]);
      expect(messageStore.getQueue(SID)[0]).toMatchObject({ notRead: true, steerUuid: unread.id });
      expect(messageStore.isQueuePaused(SID)).toBe(true);

      answer('not-running');
      await vi.advanceTimersByTimeAsync(0);
      messageStore.ingestEvent(SID, { type: 'steer_returned', steers: [{ uuid: unread.id, text: 'not read' }] });
      expect(queue()).toEqual(all);
      // The history has it after all: read as the thread was closing.
      messageStore.replayEvents(SID, [{ type: 'user_message', text: 'not read', uuid: unread.id, steer: true }]);
      expect(queue()).toEqual(all.slice(1));
    });

    it('steers that come back one by one keep their order, ahead of one still in its hold', () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitMessage(SID, { displayText: 'later', outgoing: 'later' });
      messageStore.submitSteer(SID, { displayText: 'held one', outgoing: 'held one' });
      const back = (uuid: string) => messageStore.ingestEvent(SID, { type: 'steer_returned', steers: [{ uuid, text: uuid }] });
      back('s1');
      messageStore.markSessionStopped(SID, { byUser: true });
      back('s2');

      expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['s1', 's2', 'held one', 'later']);
    });

    it('a returned steer read after all leaves the queue', () => {
      messageStore.setIsRunning(SID, true);
      messageStore.ingestEvent(SID, { type: 'steer_returned', steers: [{ uuid: 's9', text: 'maybe' }] });
      expect(messageStore.getQueue(SID).map((m) => m.steerUuid)).toEqual(['s9']);

      messageStore.ingestEvent(SID, { type: 'user_message', text: 'maybe', uuid: 's9', steer: true });

      expect(messageStore.getQueue(SID)).toEqual([]);
    });

    it('replaying history leaves a held steer for the turn running now', () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitSteer(SID, { displayText: 'held', outgoing: 'held' });

      messageStore.replayEvents(SID, [{ type: 'user_message', text: 'old' }, result]);

      expect(messageStore.getSteers(SID).map((s) => s.phase)).toEqual(['holding']);
      expect(messageStore.getQueue(SID)).toEqual([]);
    });

    it('a steer still on its way to main goes ahead of the queue if the turn ends meanwhile', async () => {
      let answer!: (outcome: 'steered' | 'not-running' | 'unsupported') => void;
      mockGroveBench.steerMessage.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
      messageStore.setIsRunning(SID, true);
      messageStore.submitMessage(SID, { displayText: 'queued', outgoing: 'queued' });
      messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' });
      await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
      mockGroveBench.sendMessage.mockClear();

      messageStore.ingestEvent(SID, result);
      expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();

      answer('not-running');
      await vi.advanceTimersByTimeAsync(0);
      expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'steer', undefined, undefined, SENT);
      expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['queued']);
    });

    it('Send now steers a queued text message while the agent works', () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitMessage(SID, { displayText: 'now please', outgoing: 'now please' });

      expect(messageStore.steerQueued(SID, messageStore.getQueue(SID)[0].id)).toBe(true);

      expect(messageStore.getQueue(SID)).toEqual([]);
      expect(messageStore.getSteers(SID).map((s) => s.outgoing)).toEqual(['now please']);
    });

    it("won't steer a queued command or a message with images", () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitCommand(SID, '/compact');
      messageStore.submitMessage(SID, { displayText: 'pic', outgoing: 'pic', images: [{ data: 'A', mediaType: 'image/png', name: 'a.png' }] });

      for (const item of messageStore.getQueue(SID)) expect(messageStore.steerQueued(SID, item.id)).toBe(false);
      expect(messageStore.getSteers(SID)).toEqual([]);
    });
  });

  it('Undo is withdrawn once a merged message has been sent, so nothing goes twice', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.submitMessage(SID, { displayText: 'b', outgoing: 'b' });
    messageStore.mergeQueue(SID);
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, result);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'a\n\nb', undefined, undefined, SENT);
    expect(messageStore.getQueueUndo(SID)).toBeNull();

    messageStore.undoQueueChange(SID);
    expect(messageStore.getQueue(SID)).toEqual([]);
  });

  it('removing the message being edited lets the rest of the queue go', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.submitMessage(SID, { displayText: 'b', outgoing: 'b' });
    const [a] = messageStore.getQueue(SID);
    messageStore.editQueuedMessage(SID, a.id);
    messageStore.ingestEvent(SID, result); // held by the edit
    mockGroveBench.sendMessage.mockClear();

    messageStore.removeQueuedMessage(SID, a.id);

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'b', undefined, undefined, SENT);
  });

  it('moving the edited message off the front lets the next one go', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.submitMessage(SID, { displayText: 'b', outgoing: 'b' });
    const [a] = messageStore.getQueue(SID);
    messageStore.editQueuedMessage(SID, a.id);
    messageStore.ingestEvent(SID, result);
    mockGroveBench.sendMessage.mockClear();

    messageStore.moveQueuedMessage(SID, a.id, 1);

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'b', undefined, undefined, SENT);
  });

  it('text put in the box while a queued message is edited joins the draft put aside', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.setDraft(SID, 'mine');
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);

    messageStore.appendToPrompt(SID, 'from the terminal');
    expect(messageStore.getDraft(SID)).toBe('a');

    messageStore.cancelQueuedEdit(SID);
    expect(messageStore.getDraft(SID)).toBe('mine\nfrom the terminal');
    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['a']);
  });

  it("won't merge messages that together are over the size one message can take", () => {
    messageStore.setIsRunning(SID, true);
    const big = 'A'.repeat(Math.ceil((MAX_TOTAL_SIZE / 2 + 1) * 4 / 3));
    messageStore.submitMessage(SID, { displayText: 'one', outgoing: 'one', files: [{ data: big, mediaType: 'application/pdf', name: 'a.pdf' }] });
    messageStore.submitMessage(SID, { displayText: 'two', outgoing: 'two', files: [{ data: big, mediaType: 'application/pdf', name: 'b.pdf' }] });

    expect(messageStore.queueMergeBlocker(SID)).toMatch(/the most one message can take/);
    expect(messageStore.mergeQueue(SID)).toBe(false);
  });

  it('the rewind points leave out steers', () => {
    messageStore.messagesBySession = { [SID]: [
      { kind: 'user', id: '1', text: 'go', uuid: 'p1' },
      { kind: 'user', id: '2', text: 'also', uuid: 's1', steer: true },
    ] };
    expect(messageStore.getRewindPoints(SID).map((p) => p.uuid)).toEqual(['p1']);
  });

  it('saves the queue for the next run, and forgets it with the thread', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'keep me', outgoing: 'keep me' });

    expect(loadQueues()[SID]?.map((m) => m.outgoing)).toEqual(['keep me']);

    messageStore.destroySession(SID);
    expect(loadQueues()[SID]).toBeUndefined();
  });

  describe("a new thread's first message, back from a run that closed first", () => {
    const first = { id: `first-${SID}`, displayText: 'fix it', outgoing: 'fix it', first: true };
    beforeEach(() => {
      saveFirstMessage(SID, { displayText: 'fix it', outgoing: 'fix it' });
      messageStore.queuedBySession = { [SID]: [first] };
      messageStore.queuePausedBySession = { [SID]: true };
    });

    it('goes once: Resume sends it, and the next run has it nowhere', () => {
      messageStore.resumeQueue(SID);
      expect(mockGroveBench.sendMessage).toHaveBeenCalledExactlyOnceWith(SID, 'fix it', undefined, undefined, SENT);
      logLastSent();
      expect(loadQueues()[SID]).toBeUndefined();
    });

    it('waits on when another message goes ahead of it, also after a restart', () => {
      messageStore.submitMessage(SID, { displayText: 'use pnpm', outgoing: 'use pnpm' });
      expect(mockGroveBench.sendMessage).toHaveBeenCalledExactlyOnceWith(SID, 'use pnpm', undefined, undefined, SENT);
      const uuid = logLastSent();
      expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['fix it']);

      messageStore.queuedBySession = loadQueues();
      messageStore.replayEvents(SID, [{ type: 'user_message', text: 'use pnpm', uuid }]);
      expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['fix it']);
      expect(loadQueues()[SID]?.map((m) => m.outgoing)).toEqual(['fix it']);
    });

    it('is still the first message once edited, or merged with another', () => {
      messageStore.editQueuedMessage(SID, first.id);
      messageStore.submitMessage(SID, { displayText: 'fix it now', outgoing: 'fix it now' });
      expect(messageStore.getQueue(SID)).toMatchObject([{ outgoing: 'fix it now', first: true }]);

      messageStore.queuedBySession = { [SID]: [...messageStore.getQueue(SID), { id: '2', displayText: 'later', outgoing: 'later' }] };
      expect(messageStore.mergeQueue(SID)).toBe(true);
      expect(messageStore.getQueue(SID)).toMatchObject([{ first: true }]);
    });

    it('leaves the queue when the history shows main had it after all', () => {
      messageStore.submitMessage(SID, { displayText: 'and this', outgoing: 'and this' });
      logLastSent();
      messageStore.queuedBySession = { [SID]: [first, { id: '2', displayText: 'later', outgoing: 'later' }] };
      messageStore.replayEvents(SID, [{ type: 'user_message', text: 'fix it', uuid: 'u1' }]);
      expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['later']);
      expect(loadQueues()[SID]?.map((m) => m.outgoing)).toEqual(['later']);
    });
  });

  describe('a message main has not logged yet', () => {
    const file = { name: 'a.txt', content: 'hi', type: 'text' as const };
    const fixIt = { displayText: '[a.txt] fix it', outgoing: '<file path="a.txt" length="2">\nhi\n</file>\n\nfix it', typed: { text: 'fix it', attachments: [file] } };
    const sentUuid = () => vi.mocked(mockGroveBench.sendMessage).mock.calls.at(-1)![4]!.uuid!;
    const waiting = () => messageStore.getQueue(SID).map((m) => m.outgoing);
    const shown = () => messageStore.getMessages(SID).flatMap((m) => (m.kind === 'user' ? [m.text] : []));
    /** The next run: the queue from storage, paused, and nothing else. */
    const restart = () => {
      const queues = loadQueues();
      messageStore.destroyAllSessions();
      messageStore.queuedBySession = queues;
      messageStore.queuePausedBySession = Object.fromEntries(Object.keys(queues).map((id) => [id, true]));
      vi.mocked(mockGroveBench.sendMessage).mockClear();
    };

    it('comes back whole in the paused queue after a restart, ahead of the rest, and goes under the same uuid', () => {
      messageStore.submitMessage(SID, fixIt);
      messageStore.submitMessage(SID, { displayText: 'later', outgoing: 'later' });
      const uuid = sentUuid();
      restart();

      expect(waiting()).toEqual([fixIt.outgoing, 'later']);
      expect(messageStore.getQueue(SID)[0].typed).toEqual(fixIt.typed);
      messageStore.flushQueue(SID);
      expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
      messageStore.resumeQueue(SID);
      expect(mockGroveBench.sendMessage).toHaveBeenCalledExactlyOnceWith(SID, fixIt.outgoing, undefined, undefined, { uuid });
      logLastSent();
      expect(loadQueues()[SID]?.map((m) => m.outgoing)).toEqual(['later']);
    });

    it('is not offered again when the history has it after all', () => {
      messageStore.submitMessage(SID, { displayText: 'go on', outgoing: 'go on' });
      const uuid = sentUuid();
      restart();
      // The same words sent before aren't it.
      messageStore.replayEvents(SID, [{ type: 'user_message', text: 'go on', uuid: 'earlier' }]);
      expect(waiting()).toEqual(['go on']);
      messageStore.replayEvents(SID, [{ type: 'user_message', text: 'go on', uuid: 'earlier' }, { type: 'user_message', text: 'go on', uuid }]);
      expect(waiting()).toEqual([]);
      expect(loadQueues()[SID]).toBeUndefined();
    });

    it('is not kept once main refused it', () => {
      messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
      messageStore.ingestEvent(SID, { type: 'error', message: 'Message not delivered', undelivered: true, uuid: sentUuid() });
      messageStore.ingestEvent(SID, { type: 'process_exit' });
      expect(loadQueues()[SID]).toBeUndefined();
      expect(waiting()).toEqual([]);
    });

    it('goes back to the paused queue, out of the thread, when its agent goes first', () => {
      messageStore.submitMessage(SID, { displayText: 'logged', outgoing: 'logged' });
      logLastSent();
      messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });
      messageStore.submitMessage(SID, fixIt);
      const uuid = sentUuid();
      messageStore.markSessionStopped(SID, { agentGone: true });
      expect(waiting()).toEqual([fixIt.outgoing]);
      expect(messageStore.isQueuePaused(SID)).toBe(true);
      expect(shown()).toEqual(['logged']);

      // Main had it on its way still.
      messageStore.ingestEvent(SID, { type: 'user_message', text: fixIt.outgoing, uuid });
      expect(waiting()).toEqual([]);
      expect(shown()).toEqual(['logged', 'fix it']);
    });

    it('comes back as the command or the Continue it was', () => {
      messageStore.submitCommand(SID, '/compact');
      restart();
      expect(messageStore.getQueue(SID)).toMatchObject([{ outgoing: '/compact', isCommand: true }]);
      messageStore.resumeQueue(SID);
      logLastSent();
      messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });
      messageStore.setIsReady(SID, true);
      messageStore.continueCutOff(SID);
      restart();
      expect(messageStore.hasQueuedContinue(SID)).toBe(true);
      expect(messageStore.isContinuePending(SID)).toBe(false);
    });

    it('goes with its thread', () => {
      messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
      expect(loadQueues()[SID]).toHaveLength(1);
      messageStore.destroySession(SID);
      expect(loadQueues()[SID]).toBeUndefined();
    });

    it('keeps a steer the agent has not read, and does not double it when main gives it back', async () => {
      vi.useFakeTimers();
      try {
        mockGroveBench.steerMessage.mockResolvedValueOnce('steered');
        messageStore.submitMessage(SID, { displayText: 'go', outgoing: 'go' });
        logLastSent();
        messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' });
        const [{ id }] = messageStore.getSteers(SID);
        await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
        restart();
        expect(messageStore.getQueue(SID)).toMatchObject([{ outgoing: 'steer', notRead: true }]);
        messageStore.ingestEvent(SID, { type: 'steer_returned', steers: [{ uuid: id, text: 'steer' }], stopped: true });
        expect(waiting()).toEqual(['steer']);
        messageStore.replayEvents(SID, [{ type: 'user_message', text: 'steer', uuid: id, steer: true }]);
        expect(waiting()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('is steered again under its uuid after a reload, as the agent may have it still, and under a new one once it was given back', async () => {
      vi.useFakeTimers();
      try {
        const steer = async () => {
          mockGroveBench.steerMessage.mockClear();
          messageStore.setIsRunning(SID, true);
          expect(messageStore.steerQueued(SID, messageStore.getQueue(SID)[0].id)).toBe(true);
          await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
          return mockGroveBench.steerMessage.mock.calls[0][2];
        };
        messageStore.setIsRunning(SID, true);
        messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' });
        await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
        const [{ id }] = messageStore.getSteers(SID);
        restart();
        expect(await steer()).toBe(id);
        messageStore.ingestEvent(SID, { type: 'steer_returned', steers: [{ uuid: id, text: 'steer' }], stopped: true });
        expect(waiting()).toEqual(['steer']);
        // The agent would pass over a uuid it has had.
        expect(await steer()).not.toBe(id);

        // Read while it is in its hold again: it doesn't go a second time.
        messageStore.submitSteer(SID, { displayText: 'another', outgoing: 'another' });
        await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
        const other = messageStore.getSteers(SID).at(-1)!.id;
        restart();
        mockGroveBench.steerMessage.mockClear();
        messageStore.setIsRunning(SID, true);
        messageStore.steerQueued(SID, messageStore.getQueue(SID).find((m) => m.steerUuid === other)!.id);
        expect(loadQueues()[SID]).toContainEqual(expect.objectContaining({ outgoing: 'another', notRead: true, steerUuid: other }));
        messageStore.ingestEvent(SID, { type: 'user_message', text: 'another', uuid: other, steer: true });
        await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
        expect(mockGroveBench.steerMessage).not.toHaveBeenCalled();
        expect(waiting()).not.toContain('another');
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps a plan that waits for its /clear, behind it', () => {
      messageStore.clearAndSend(SID, 'Carry out the plan');
      restart();
      expect(messageStore.getQueue(SID)).toMatchObject([{ outgoing: '/clear', isCommand: true }, { outgoing: 'Carry out the plan' }]);

      messageStore.resumeQueue(SID);
      logLastSent();
      expect(loadQueues()[SID]?.map((m) => m.outgoing)).toEqual(['Carry out the plan']);
      messageStore.ingestEvent(SID, { type: 'conversation_cleared' });
      messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });
      expect(vi.mocked(mockGroveBench.sendMessage).mock.calls.map(([, text]) => text)).toEqual(['/clear', 'Carry out the plan']);
      logLastSent();
      expect(loadQueues()[SID]).toBeUndefined();
    });

    it('no longer keeps the plan once it is back in the message box', () => {
      messageStore.clearAndSend(SID, 'Carry out the plan');
      logLastSent();
      expect(loadQueues()[SID]?.map((m) => m.outgoing)).toEqual(['Carry out the plan']);
      messageStore.ingestEvent(SID, { type: 'result', subtype: 'error_during_execution', isError: true, errors: ['401'] });
      expect(messageStore.getDraft(SID)).toBe('Carry out the plan');
      expect(loadQueues()[SID]).toBeUndefined();
    });
  });

  it('editQueuedMessage hands back the prompt as typed, with its attachments', () => {
    messageStore.draftBySession = {};
    messageStore.setIsRunning(SID, true);
    const attachments = [{ type: 'image' as const, name: 'a.png', dataUrl: 'data:image/png;base64,AAAA' }];
    messageStore.submitMessage(SID, {
      displayText: '[a.png] look',
      outgoing: 'look',
      images: [{ data: 'AAAA', mediaType: 'image/png', name: 'a.png' }],
      typed: { text: 'look', attachments },
    });

    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);

    expect(messageStore.promptInsertBySession[SID]).toMatchObject({ text: 'look', attachments });
    expect(messageStore.getDraft(SID)).toBe('look');
  });

  it('Stop pauses the queue; the restarted query does not fire the next item until Resume', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second' });
    mockGroveBench.sendMessage.mockClear();

    messageStore.markSessionStopped(SID);
    expect(messageStore.isQueuePaused(SID)).toBe(true);
    expect(messageStore.getIsRunning(SID)).toBe(false);

    // Restart connects idle — still held
    messageStore.ingestEvent(SID, init);
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    expect(messageStore.getQueue(SID)).toHaveLength(1);

    messageStore.resumeQueue(SID);
    expect(messageStore.isQueuePaused(SID)).toBe(false);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'second', undefined, undefined, SENT);
    expect(messageStore.getQueue(SID)).toEqual([]);
  });

  it('Stop with an empty queue does not leave a pause behind', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.markSessionStopped(SID);
    expect(messageStore.isQueuePaused(SID)).toBe(false);
  });

  it('a new prompt typed while paused and idle is sent ahead of the held items', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'held', outgoing: 'held' });
    messageStore.markSessionStopped(SID);
    mockGroveBench.sendMessage.mockClear();

    expect(messageStore.canSendNow(SID)).toBe(true);
    const outcome = messageStore.submitMessage(SID, { displayText: 'correction', outgoing: 'correction' });

    expect(outcome).toBe('sent');
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'correction', undefined, undefined, SENT);
    // Still paused: the held item waits for an explicit Resume
    expect(messageStore.isQueuePaused(SID)).toBe(true);
    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['held']);
    messageStore.ingestEvent(SID, result);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('removing the last paused item clears the pause', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'held', outgoing: 'held' });
    messageStore.markSessionStopped(SID);
    const [held] = messageStore.getQueue(SID);

    messageStore.removeQueuedMessage(SID, held.id);

    expect(messageStore.isQueuePaused(SID)).toBe(false);
  });

  it('rewind pauses the queue', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'held', outgoing: 'held' });

    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'none', conversationOnly: true });

    expect(messageStore.isQueuePaused(SID)).toBe(true);
    expect(messageStore.getQueue(SID)).toHaveLength(1);
  });

  it('a usage limit holds the queue instead of sending the next item into it', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'held', outgoing: 'held' });
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, { type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1_900_000_000 });
    messageStore.ingestEvent(SID, result);

    expect(messageStore.isQueuePaused(SID)).toBe(true);
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['held']);

    messageStore.resumeQueue(SID);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'held', undefined, undefined, SENT);
  });

  it('a usage warning does not hold the queue', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'next', outgoing: 'next' });
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, { type: 'rate_limit', status: 'allowed_warning', utilization: 0.9 });
    messageStore.ingestEvent(SID, result);

    expect(messageStore.isQueuePaused(SID)).toBe(false);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'next', undefined, undefined, SENT);
  });

  it('a usage limit reported while nothing was queued still holds what is queued after it', () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.ingestEvent(SID, { type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour', resetsAt });
    messageStore.submitMessage(SID, { displayText: 'later', outgoing: 'later' });
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, result);

    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    expect(messageStore.isQueuePaused(SID)).toBe(true);
  });

  it('after Resume, a turn that hits the same limit again holds the rest, with no new limit event', () => {
    // The SDK reports a limit only when it changes.
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second' });
    messageStore.submitMessage(SID, { displayText: 'third', outgoing: 'third' });
    messageStore.ingestEvent(SID, { type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour', resetsAt });
    messageStore.ingestEvent(SID, result);
    mockGroveBench.sendMessage.mockClear();

    messageStore.resumeQueue(SID);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'second', undefined, undefined, SENT);

    messageStore.ingestEvent(SID, result);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledTimes(1);
    expect(messageStore.isQueuePaused(SID)).toBe(true);
    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['third']);
  });

  it('a limit that extra usage covers does not hold the queue', () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'next', outgoing: 'next' });
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, { type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour', resetsAt, extraUsage: true });
    messageStore.ingestEvent(SID, result);

    expect(messageStore.isRateLimited(SID)).toBe(false);
    expect(messageStore.isQueuePaused(SID)).toBe(false);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'next', undefined, undefined, SENT);
  });

  it('a limit whose reset has passed no longer holds the queue', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.ingestEvent(SID, { type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) - 60 });
    messageStore.clearQueue(SID);
    messageStore.submitMessage(SID, { displayText: 'next', outgoing: 'next' });
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, result);

    expect(messageStore.isRateLimited(SID)).toBe(false);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'next', undefined, undefined, SENT);
  });

  it('a usage limit in replayed history does not hold the queue', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'next', outgoing: 'next' });

    messageStore.replayEvents(SID, [{ type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour' }]);

    expect(messageStore.isQueuePaused(SID)).toBe(false);
  });

  describe('Resume at reset', () => {
    const MINUTE = 60_000;
    /** Two held by a limit that resets in an hour, on a thread that is up. */
    function holdTwo() {
      messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
      messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second' });
      messageStore.submitMessage(SID, { displayText: 'third', outgoing: 'third' });
      limit(60);
      messageStore.ingestEvent(SID, result);
      mockGroveBench.sendMessage.mockClear();
    }
    const limit = (minutes: number, rateLimitType = 'five_hour') => messageStore.ingestEvent(SID, {
      type: 'rate_limit', status: 'rejected', rateLimitType, resetsAt: Date.now() / 1000 + minutes * 60,
    });
    const sent = () => mockGroveBench.sendMessage.mock.calls.map((c) => c[1]);
    const setStatus = (status: 'running' | 'sleeping' | 'stopped' | 'error') => {
      sessionStore.sessions = [{ id: SID, branch: 'b', repoPath: '/r', status }];
    };

    beforeEach(() => {
      vi.useFakeTimers({ now: 1_800_000_000_000 });
      setStatus('running');
    });
    afterEach(() => {
      messageStore.destroyAllSessions();
      vi.advanceTimersByTime(MINUTE);
      vi.useRealTimers();
      sessionStore.sessions = [];
    });

    it('is off until asked for: past the reset the queue still waits', () => {
      holdTwo();
      expect(messageStore.queueLimitReset(SID)).toBe(1_800_003_600);
      vi.advanceTimersByTime(90 * MINUTE);
      expect(sent()).toEqual([]);
      expect(messageStore.isQueuePaused(SID)).toBe(true);
    });

    it('sends the messages one turn each, a minute after the reset', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      vi.advanceTimersByTime(60 * MINUTE + 30_000);
      expect(sent()).toEqual([]);
      vi.advanceTimersByTime(MINUTE);
      expect(sent()).toEqual(['second']);
      expect(messageStore.getQueueResumeAt(SID)).toBeNull();
      messageStore.ingestEvent(SID, result);
      expect(sent()).toEqual(['second', 'third']);
    });

    it('wakes a thread put to sleep meanwhile', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      setStatus('sleeping');
      vi.advanceTimersByTime(62 * MINUTE);
      expect(sent()).toEqual(['second']);
    });

    it.each([
      ['Keep paused', () => messageStore.keepQueuePaused(SID)],
      ['Stop', () => messageStore.markSessionStopped(SID, { byUser: true })],
      ['a rewind', () => messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'none', conversationOnly: true })],
    ])('%s takes it back', (_name, act) => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      act();
      expect(messageStore.getQueueResumeAt(SID)).toBeNull();
      vi.advanceTimersByTime(62 * MINUTE);
      expect(sent()).toEqual([]);
      expect(messageStore.isQueuePaused(SID)).toBe(true);
    });

    it('waits for a thread whose agent ended by itself to be brought back', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      setStatus('stopped');
      messageStore.markSessionStopped(SID);
      vi.advanceTimersByTime(62 * MINUTE);
      expect(sent()).toEqual([]);
      setStatus('running');
      vi.advanceTimersByTime(MINUTE);
      expect(sent()).toEqual(['second']);
    });

    it('after the PC slept past the reset, gives threads until the next check', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      vi.setSystemTime(Date.now() + 8 * 60 * MINUTE);
      vi.advanceTimersByTime(20_000);
      expect(sent()).toEqual([]);
      vi.advanceTimersByTime(20_000);
      expect(sent()).toEqual(['second']);
    });

    it('sends to a thread whose agent failed to start, as Resume does', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      setStatus('error');
      vi.advanceTimersByTime(62 * MINUTE);
      expect(sent()).toEqual(['second']);
    });

    it('stays on when an old rewind is replayed', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      messageStore.replayEvents(SID, [{ type: 'rewind', toMessageId: 'none', conversationOnly: true }]);
      expect(messageStore.getQueueResumeAt(SID)).not.toBeNull();
    });

    it('waits for a history that is still loading', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      messageStore.setHistoryLoaded(SID, false);
      vi.advanceTimersByTime(62 * MINUTE);
      expect(sent()).toEqual([]);
      messageStore.setHistoryLoaded(SID, true);
      vi.advanceTimersByTime(20_000);
      expect(sent()).toEqual(['second']);
    });

    it('stays off after Undo when it was taken back since', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      messageStore.removeQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
      messageStore.keepQueuePaused(SID);
      messageStore.undoQueueChange(SID);
      expect(messageStore.getQueue(SID)).toHaveLength(2);
      expect(messageStore.getQueueResumeAt(SID)).toBeNull();
    });

    it('keeps a later time through Undo', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      messageStore.removeQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
      limit(3 * 24 * 60, 'seven_day');
      const at = messageStore.getQueueResumeAt(SID);
      messageStore.undoQueueChange(SID);
      expect(messageStore.getQueueResumeAt(SID)).toBe(at);
    });

    it('moves on to a later limit hit meanwhile', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      messageStore.sendQueuedNow(SID, messageStore.getQueue(SID)[0].id);
      limit(3 * 24 * 60, 'seven_day');
      messageStore.ingestEvent(SID, result);
      expect(messageStore.getQueueResumeAt(SID)).toBe(1_800_000_000_000 + (3 * 24 * 60 + 1) * MINUTE);
      vi.advanceTimersByTime(62 * MINUTE);
      expect(sent()).toEqual(['second']);
      expect(messageStore.isQueuePaused(SID)).toBe(true);
    });

    it('goes with a cleared queue, and comes back with Undo', () => {
      holdTwo();
      messageStore.resumeQueueAtReset(SID);
      const at = messageStore.getQueueResumeAt(SID);
      messageStore.clearQueue(SID);
      expect(messageStore.getQueueResumeAt(SID)).toBeNull();
      messageStore.undoQueueChange(SID);
      expect(messageStore.getQueueResumeAt(SID)).toBe(at);
    });
  });

  it('slash commands queue while running and dispatch through sendCommand', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    mockGroveBench.sendMessage.mockClear();

    expect(messageStore.submitCommand(SID, '/compact')).toBe('queued');
    expect(messageStore.getQueue(SID)[0]).toMatchObject({ outgoing: '/compact', isCommand: true });
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();

    messageStore.ingestEvent(SID, result);

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, '/compact', undefined, undefined, SENT);
    const last = messageStore.getMessages(SID).at(-1) as any;
    expect(last.kind).toBe('user');
    expect(last.text).toBe('/compact');
  });

  it('/clear queued behind a turn goes out when it ends', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitCommand(SID, '/clear');
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalledWith(SID, '/clear', undefined, undefined, SENT);

    messageStore.ingestEvent(SID, result);

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, '/clear', undefined, undefined, SENT);
  });

  it('/rewind is client-side and never queued, even while running', () => {
    messageStore.setIsRunning(SID, true);

    expect(messageStore.submitCommand(SID, '/rewind')).toBe('sent');

    expect(messageStore.getQueue(SID)).toEqual([]);
    expect(messageStore.rewindDialogOpen[SID]).toBe(true);
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
  });

  it('a slash command sent while idle goes straight out', () => {
    expect(messageStore.submitCommand(SID, '/compact')).toBe('sent');
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, '/compact', undefined, undefined, SENT);
  });

  it('process_exit and error do not fire queued prompts (no query to receive them)', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second' });
    mockGroveBench.sendMessage.mockClear();

    messageStore.ingestEvent(SID, { type: 'error', message: 'boom' });
    messageStore.ingestEvent(SID, { type: 'process_exit' });

    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    expect(messageStore.getQueue(SID)).toHaveLength(1);
    // ...and it waits for Resume, also once an agent is up again
    expect(messageStore.isQueuePaused(SID)).toBe(true);
    messageStore.ingestEvent(SID, init);
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    messageStore.resumeQueue(SID);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'second', undefined, undefined, SENT);
  });

  it('after a message that never reached the agent, a new one goes ahead of the queue', () => {
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second' });
    messageStore.ingestEvent(SID, { type: 'error', message: 'Message not delivered', undelivered: true });
    messageStore.ingestEvent(SID, { type: 'process_exit' });
    mockGroveBench.sendMessage.mockClear();

    expect(messageStore.isQueuePaused(SID)).toBe(true);
    expect(messageStore.submitMessage(SID, { displayText: 'again', outgoing: 'again' })).toBe('sent');
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'again', undefined, undefined, SENT);
    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['second']);
  });

  it('tells an agent that ended at work from an idle one, once', () => {
    messageStore.ingestEvent(SID, { type: 'process_exit' });
    expect(messageStore.takeEndedAtWork(SID)).toBe(false);

    // Idle itself, with a background agent still working.
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'bg', toolUseId: 'bg', description: 'Check', taskType: 'local_agent' });
    messageStore.ingestEvent(SID, { type: 'process_exit' });
    expect(messageStore.takeEndedAtWork(SID)).toBe(true);
    expect(messageStore.takeEndedAtWork(SID)).toBe(false);
  });

  describe('a turn that fails', () => {
    const failed: AgentEvent = { type: 'result', subtype: 'success', isError: true, result: 'Invalid API key' };

    it('holds the rest of the queue until the user resumes it', () => {
      for (const text of ['one', 'two', 'three']) messageStore.submitMessage(SID, { displayText: text, outgoing: text });
      mockGroveBench.sendMessage.mockClear();

      messageStore.ingestEvent(SID, failed);
      expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
      expect(messageStore.isQueuePaused(SID)).toBe(true);
      expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['two', 'three']);

      // Resume tries the next one, and holds again if that fails too.
      messageStore.resumeQueue(SID);
      messageStore.ingestEvent(SID, failed);
      expect(mockGroveBench.sendMessage).toHaveBeenCalledTimes(1);
      expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['three']);
    });

    it("leaves the queue as it is for a replayed one, or the end of the user's own Stop", () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitMessage(SID, { displayText: 'next', outgoing: 'next' });
      messageStore.replayEvents(SID, [failed]);
      expect(messageStore.isQueuePaused(SID)).toBe(false);

      mockGroveBench.sendMessage.mockClear();
      messageStore.setIsRunning(SID, true);
      messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
      delete messageStore.queuePausedBySession[SID];
      messageStore.ingestEvent(SID, failed);
      expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'next', undefined, undefined, SENT);
    });
  });

  it("doesn't send a message whose files a restart lost until the user says so, or attaches them again", () => {
    const queued = (id: string, lost?: string[]) => ({ id, displayText: id, outgoing: id, ...(lost ? { lost } : {}) });
    const sent = () => mockGroveBench.sendMessage.mock.calls.map(([, text]) => text);
    const done: AgentEvent = { type: 'result', subtype: 'success', isError: false };
    messageStore.queuedBySession = { [SID]: [queued('one'), queued('two', ['a.png']), queued('three', ['b.png']), queued('four')] };
    messageStore.pauseQueue(SID);

    messageStore.resumeQueue(SID);
    messageStore.ingestEvent(SID, done);
    expect(sent()).toEqual(['one']);
    expect(messageStore.isQueuePaused(SID)).toBe(true);

    messageStore.resumeQueue(SID);
    messageStore.ingestEvent(SID, done);
    expect(sent()).toEqual(['one', 'two']);

    messageStore.editQueuedMessage(SID, 'three');
    messageStore.submitMessage(SID, { displayText: 'three', outgoing: 'three', typed: { text: 'three', attachments: [] } });
    messageStore.resumeQueue(SID);
    messageStore.ingestEvent(SID, done);
    expect(sent()).toEqual(['one', 'two', 'three', 'four']);
  });

  it('merging keeps which files a restart lost', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.queuedBySession = { [SID]: [{ id: '1', displayText: 'one', outgoing: 'one', lost: ['a.png'] }, { id: '2', displayText: 'two', outgoing: 'two' }] };
    messageStore.mergeQueue(SID);
    expect(messageStore.getQueue(SID)).toMatchObject([{ lost: ['a.png'] }]);
  });

  it('destroySession drops the queue and pause state', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'a', outgoing: 'a' });
    messageStore.markSessionStopped(SID);

    messageStore.destroySession(SID);

    expect(messageStore.queuedBySession[SID]).toBeUndefined();
    expect(messageStore.queuePausedBySession[SID]).toBeUndefined();
  });
});

describe('appendToPrompt', () => {
  it('updates the draft and raises an insert request', () => {
    messageStore.setDraft(SID, '');
    messageStore.appendToPrompt(SID, 'first');
    expect(messageStore.getDraft(SID)).toBe('first');
    expect(messageStore.promptInsertBySession[SID]).toEqual({ text: 'first', nonce: 1 });

    messageStore.appendToPrompt(SID, 'second');
    expect(messageStore.getDraft(SID)).toBe('first\nsecond');
    expect(messageStore.promptInsertBySession[SID].nonce).toBe(2);
  });
});

describe('findMessageForEvent', () => {
  const id = 'jump-target';
  /** The thread's history as main has it. */
  let log: AgentEvent[] = [];
  let send!: (event: AgentEvent, index?: number) => void;
  /** An event arrives as main sends it: logged first, with its place there. */
  const live = (...events: AgentEvent[]) => {
    for (const event of events) send(event, log.push(event) - 1);
  };
  const ask = (n: string): AgentEvent => ({ type: 'user_message', text: `ask ${n}`, uuid: `u${n}` });
  const answer = (n: string): AgentEvent => ({ type: 'assistant_text', text: `answer ${n}`, uuid: `a${n}` });
  const done: AgentEvent = { type: 'result', subtype: 'success', isError: false };
  const call = (n: string): AgentEvent => ({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: n }, toolUseId: n, uuid: `c${n}` });
  const returned = (n: string): AgentEvent => ({ type: 'tool_result', toolUseId: n, content: `out ${n}`, isError: false });
  const turn = (n: string) => [ask(n), answer(n), done];
  /** Open the thread on its newest `size` events. */
  const open = (size: number) => {
    const from = Math.max(0, log.length - size);
    messageStore.setPagination(id, log.length, from);
    messageStore.replayEvents(id, log.slice(from), undefined, from);
  };
  /** What the event at `index` leads to. */
  const target = async (index: number) => {
    const found = await messageStore.findMessageForEvent(id, index);
    const m = messageStore.getMessages(id).find((x) => x.id === found);
    if (!m) return found;
    return m.kind === 'tool_call' || m.kind === 'question' ? `${m.kind} ${m.toolUseId}` : 'text' in m ? m.text : m.kind;
  };

  beforeEach(() => {
    log = [];
    mockGroveBench.onAgentEvent.mockImplementation(((_id: string, cb: typeof send) => { send = cb; return vi.fn(); }) as never);
    mockGroveBench.getEventHistoryPage.mockImplementation((async (_id: string, limit: number, before = log.length) => {
      const end = Math.min(before, log.length);
      const startIndex = Math.max(0, end - limit);
      return { events: log.slice(startIndex, end), totalCount: log.length, startIndex, turn: IDLE_TURN };
    }));
    messageStore.subscribe(id);
  });
  afterEach(() => {
    messageStore.destroySession(id);
    mockGroveBench.onAgentEvent.mockReset().mockImplementation(() => vi.fn());
    mockGroveBench.getEventHistoryPage.mockReset().mockResolvedValue({ events: [], totalCount: 0, startIndex: 0, turn: IDLE_TURN });
  });

  it('finds every message of a new thread, in any order, ones with no uuid too', async () => {
    messageStore.addUserMessage(id, 'ask 1');
    live(...turn('1'), { type: 'status', message: 'a note' }, ...turn('2'));

    expect(await target(6)).toBe('result');
    expect(await target(0)).toBe('ask 1');
    expect(await target(5)).toBe('answer 2');
    expect(await target(3)).toBe('a note');
    expect(await messageStore.findMessageForEvent(id, 2)).toBe(messageStore.getMessages(id).find((m) => m.kind === 'result')!.id);
  });

  it('finds what arrived after a thread was reopened, and what was there', async () => {
    log = [...turn('1'), ...turn('2')];
    open(200);
    live(...turn('3'), { type: 'files_made', files: [{ path: 'one.pdf', kind: 'pdf', size: 1 }] }, answer('4'));

    expect(await target(7)).toBe('answer 3');
    expect(await target(9)).toBe('files_made');
    expect(await target(4)).toBe('answer 2');
    expect(await target(10)).toBe('answer 4');
  });

  it('finds an event held while the history page loaded', async () => {
    log = turn('1');
    messageStore.holdLiveEvents(id);
    live(ask('2'));
    const page = [...log];
    live(answer('2'));
    messageStore.setPagination(id, page.length, 0);
    messageStore.replayEvents(id, page, undefined, 0);
    messageStore.releaseLiveEvents(id, page);

    expect(await target(3)).toBe('ask 2');
    expect(await target(4)).toBe('answer 2');
  });

  it('finds the messages after a rewind, not the ones it took out', async () => {
    log = turn('1');
    open(200);
    live(...turn('2'), ...turn('3'));
    log = log.slice(0, 3);
    live({ type: 'rewind', toMessageId: 'u2' }, ...turn('4'));

    expect(await target(4)).toBe('ask 4');
    expect(await target(5)).toBe('answer 4');
    expect(await target(1)).toBe('answer 1');
    expect(await target(7)).toBeNull();
  });

  it('finds the messages after a /clear, whose history starts again', async () => {
    log = [...turn('1'), ...turn('2')];
    open(200);
    log = [];
    send({ type: 'conversation_cleared' });
    live(...turn('3'));

    expect(await target(0)).toBe('ask 3');
    expect(await target(1)).toBe('answer 3');
    expect(await target(4)).toBeNull();
  });

  it('finds the messages of older pages, and still the live ones', async () => {
    log = [...turn('1'), ...turn('2'), ...turn('3')];
    open(3);
    live(...turn('4'));
    await messageStore.loadOlderUntil(id, 0);

    expect(await target(1)).toBe('answer 1');
    expect(await target(4)).toBe('answer 2');
    expect(await target(10)).toBe('answer 4');
  });

  it("goes to a result's own call, among calls made together", async () => {
    live(ask('1'), call('one'), call('two'), returned('one'), returned('two'), answer('1'));

    expect(await target(3)).toBe('tool_call one');
    expect(await target(4)).toBe('tool_call two');
  });

  it("goes to the call before a result, not a later one with the same id", async () => {
    live(call('one'), returned('one'), answer('1'), call('one'), returned('one'));

    const calls = messageStore.getMessages(id).filter((m) => m.kind === 'tool_call');
    expect(await messageStore.findMessageForEvent(id, 1)).toBe(calls[0].id);
    expect(await messageStore.findMessageForEvent(id, 4)).toBe(calls[1].id);
  });

  it("goes to a result's call in an older page", async () => {
    log = [ask('1'), call('long'), ...Array.from({ length: 300 }, (_, i) => answer(`n${i}`)), returned('long'), answer('1')];
    open(2);

    expect(await target(302)).toBe('tool_call long');
  });

  it("goes to the call that started a subagent for what the subagent did, reading back no further", async () => {
    const by = (parentToolUseId: string, event: AgentEvent) => ({ ...event, parentToolUseId }) as AgentEvent;
    log = [
      ...Array.from({ length: 500 }, (_, i) => answer(`n${i}`)),
      call('agent'), by('agent', call('nested')), by('nested', call('task')),
      ...Array.from({ length: 300 }, (_, i) => answer(`m${i}`)),
      by('nested', returned('task')), by('agent', returned('nested')),
    ];
    open(2);

    expect(await target(803)).toBe('tool_call agent');
    expect(messageStore.olderEventCount(id)).toBeGreaterThan(200);
    expect(await target(804)).toBe('tool_call agent');
  });

  it.each(['live', 'reopened'])('goes to what waits for you in place of its call, and to the call once answered (%s)', async (how) => {
    const asked = (id: string, toolCategory: 'question' | 'bash'): AgentEvent[] => {
      const use = { toolName: 'Tool', toolInput: {}, toolUseId: id, toolCategory };
      return [{ type: 'assistant_tool_use', ...use, uuid: `c${id}` }, { type: 'tool_update', toolUseId: id, toolInput: { more: 1 } }, { type: 'permission_request', ...use, requestId: `r${id}` }];
    };
    const events = [...asked('q', 'question'), ...asked('p', 'bash')];
    if (how === 'live') live(...events);
    else {
      log = events;
      open(200);
      messageStore.resolveReplayedPermissions(id, new Set(['rq', 'rp']));
    }

    expect([await target(0), await target(1)]).toEqual(['question q', 'question q']);
    expect([await target(3), await target(4)]).toEqual(['permission', 'permission']);

    live({ type: 'permission_resolved', requestId: 'rq', toolUseId: 'q', decision: 'deny', message: 'This' },
      { type: 'permission_resolved', requestId: 'rp', toolUseId: 'p', decision: 'allow' });

    expect([await target(0), await target(3)]).toEqual(['tool_call q', 'tool_call p']);
  });

  it("goes to a subagent's question, which the thread shows, for its answer", async () => {
    const question = { toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which?', options: [] }] }, toolUseId: 'q', toolCategory: 'question' as const };
    live(call('agent'), { type: 'assistant_tool_use', ...question, uuid: 'cq', parentToolUseId: 'agent' }, { type: 'permission_request', ...question, requestId: 'r' },
      { type: 'permission_resolved', requestId: 'r', toolUseId: 'q', decision: 'deny', message: 'This one' });

    expect(await target(3)).toBe('question q');
  });

  it("goes to the question for a question's answer", async () => {
    const question = { toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which?', options: [] }] }, toolUseId: 'q', toolCategory: 'question' as const };
    live(ask('1'), { type: 'assistant_tool_use', ...question, uuid: 'cq' }, { type: 'permission_request', ...question, requestId: 'r' }, returned('q'));

    expect(await target(3)).toBe('question q');
  });

  it('does not take the text a stop left half written for what ended the turn', async () => {
    live(ask('1'), answer('1'));
    messageStore.streamingText[id] = 'half a reply';
    live(done);

    expect(await target(2)).toBe('result');
  });

  it('finds nothing for a message that never joined the thread, rather than another one', async () => {
    live(...turn('1'));
    log.push({ type: 'user_message', text: 'turned away', uuid: 'away' });

    expect(await target(3)).toBeNull();
    expect(await target(20)).toBeNull();
  });

  it("finds nothing in the place of a prompt that was sent again", async () => {
    live(ask('1'));
    log[0] = { type: 'sent_again' };
    messageStore.messagesBySession[id] = [];
    live(...turn('2'));

    expect(await target(0)).toBeNull();
    expect(await target(1)).toBe('ask 2');
  });

  it("fails when the history can't be read", async () => {
    live(call('one'), returned('one'));
    mockGroveBench.getEventHistoryPage.mockRejectedValue(new Error('disk error'));

    await expect(messageStore.findMessageForEvent(id, 1)).rejects.toThrow('disk error');
  });

  it('knows where a question held during a stop is', async () => {
    live(ask('1'), { type: 'assistant_tool_use', toolName: 'Agent', toolInput: {}, toolUseId: 'bg', uuid: 'cbg' },
      { type: 'task_started', taskId: 't', toolUseId: 'bg', description: 'look' }, returned('bg'));
    messageStore.markSessionStopped(id, { byUser: true, keepBackground: true });
    live({ type: 'elicitation_request', requestId: 'e', request: { serverName: 'jira', message: 'Which one?' } } as AgentEvent,
      { type: 'mode_sync', mode: 'default', source: 'session' });

    expect(await target(4)).toBe('elicitation');
  });
});

describe('/clear that never happened', () => {
  it('does not wipe the chat at a later start, and puts a follow-up back in the prompt', () => {
    const id = 'clear-failed';
    messageStore.addUserMessage(id, 'keep me');
    messageStore.clearAndSend(id, 'then do this');

    // Main: not delivered.
    messageStore.ingestEvent(id, { type: 'error', message: 'Message not delivered' });
    messageStore.ingestEvent(id, { type: 'process_exit' });
    expect(messageStore.getDraft(id)).toContain('then do this');

    // Much later: a restart or wake.
    messageStore.ingestEvent(id, { type: 'system_init', model: 'opus', tools: [], sessionId: 'p1' } as unknown as AgentEvent);

    expect(messageStore.getMessages(id).some((m) => m.kind === 'user' && (m as { text: string }).text === 'keep me')).toBe(true);
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalledWith(id, 'then do this', undefined, undefined, SENT);
    messageStore.destroySession(id);
  });

  const init = { type: 'system_init', model: 'opus', tools: [], sessionId: 'p1' } as AgentEvent;
  const ends: Record<string, (id: string) => void> = {
    'the agent refuses it': (id) => messageStore.ingestEvent(id, { type: 'result', subtype: 'error_during_execution', isError: true, errors: ['not cleared'] }),
    'the user stops it': (id) => {
      messageStore.markSessionStopped(id, { byUser: true });
      messageStore.ingestEvent(id, { type: 'result', subtype: 'success', isError: false });
    },
    'the agent is gone': (id) => messageStore.markSessionStopped(id, { agentGone: true }),
  };
  it.each(Object.keys(ends))('keeps the thread at the next start when %s', (how) => {
    const id = 'clear-not-done';
    messageStore.addUserMessage(id, 'keep me');
    messageStore.clearAndSend(id, 'then do this');

    ends[how](id);
    messageStore.ingestEvent(id, { type: 'mode_sync', mode: 'default', source: 'session' });
    messageStore.ingestEvent(id, init);
    messageStore.ingestEvent(id, { type: 'result', subtype: 'success', isError: false });

    expect(messageStore.getMessages(id)).toContainEqual(expect.objectContaining({ kind: 'user', text: 'keep me' }));
    expect(messageStore.getDraft(id)).toContain('then do this');
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalledWith(id, 'then do this', undefined, undefined, SENT);
    messageStore.destroySession(id);
  });
});

describe('a message for after /clear', () => {
  const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };

  it('goes once the turn that cleared the thread has ended, not after one before it', () => {
    const id = 'clear-then-send';
    messageStore.clearAndSend(id, 'then do this');
    messageStore.ingestEvent(id, ended); // the turn /clear waited for
    messageStore.ingestEvent(id, { type: 'conversation_cleared' });
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalledWith(id, 'then do this', undefined, undefined, SENT);

    messageStore.ingestEvent(id, ended);
    messageStore.ingestEvent(id, ended);

    expect(vi.mocked(mockGroveBench.sendMessage).mock.calls.filter(([, text]) => text === 'then do this')).toHaveLength(1);
    expect(messageStore.getMessages(id)).toContainEqual(expect.objectContaining({ kind: 'user', text: 'then do this' }));
    messageStore.destroySession(id);
  });
});

describe('queued messages and a message for after /clear', () => {
  const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };
  const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });
  const sent = () => vi.mocked(mockGroveBench.sendMessage).mock.calls.map(([, text]) => text);
  const waiting = () => messageStore.getQueue(SID).map((m) => m.outgoing);

  it('sends the plan before what is queued, however it was queued', () => {
    say('write a plan');
    say('then the changelog');
    messageStore.submitSteer(SID, { displayText: 'and mind the tests', outgoing: 'and mind the tests' });
    messageStore.clearAndSend(SID, 'PLAN');
    messageStore.ingestEvent(SID, ended); // the turn the plan was written in

    // Neither a new message nor Send on a queued one goes in between.
    expect(say('one more')).toBe('queued');
    expect(messageStore.sendQueuedNow(SID, messageStore.getQueue(SID)[0].id)).toBe(false);
    messageStore.ingestEvent(SID, { type: 'conversation_cleared' });
    messageStore.ingestEvent(SID, ended);

    expect(sent()).toEqual(['write a plan', '/clear', 'PLAN']);
    expect(waiting()).toEqual(['and mind the tests', 'then the changelog', 'one more']);
    messageStore.ingestEvent(SID, ended);
    expect(sent().at(-1)).toBe('and mind the tests');
  });

  it('shows the thread working while the /clear runs, so Stop gives the plan back', () => {
    say('write a plan');
    say('then the changelog');
    messageStore.clearAndSend(SID, 'PLAN');
    messageStore.ingestEvent(SID, ended); // the turn the plan was written in
    expect(messageStore.getIsRunning(SID)).toBe(true);

    messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
    expect(messageStore.getDraft(SID)).toBe('PLAN');
    expect(waiting()).toEqual(['then the changelog']);
    expect(messageStore.canSendNow(SID)).toBe(true);
  });

  it('steers nothing into the turn that is about to be cleared', () => {
    say('write a plan');
    say('queued');
    messageStore.clearAndSend(SID, 'PLAN');

    expect(messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' })).toBe('queued');
    expect(messageStore.steerQueued(SID, messageStore.getQueue(SID)[0].id)).toBe(false);
    expect(waiting()).toEqual(['queued', 'steer']);
  });

  it.each([
    ['fails', [ended, { ...ended, isError: true, errors: ['not cleared'] }]],
    ['ends without clearing anything', [ended, ended]],
  ] as [string, AgentEvent[]][])('puts the plan in the box and holds the queue when the /clear %s', (_how, results) => {
    say('write a plan');
    say('then the changelog');
    messageStore.clearAndSend(SID, 'PLAN');
    for (const r of results) messageStore.ingestEvent(SID, r);

    expect(messageStore.getDraft(SID)).toBe('PLAN');
    expect(sent()).toEqual(['write a plan', '/clear']);
    expect(waiting()).toEqual(['then the changelog']);
    expect(messageStore.isQueuePaused(SID)).toBe(true);
    messageStore.resumeQueue(SID);
    expect(sent().at(-1)).toBe('then the changelog');
  });
});

describe("a usage limit of an agent the thread was switched from", () => {
  beforeEach(() => { vi.useFakeTimers({ now: 1_800_000_000_000 }); });
  // The check for due queues runs until none is left.
  afterEach(() => {
    messageStore.destroyAllSessions();
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
  });

  const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };
  const limit = (): AgentEvent => ({ type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.now() / 1000 + 3600 });
  const switched: AgentEvent = { type: 'agent_changed', from: 'claude-code', to: 'codex', fromName: 'Claude Code', toName: 'Codex', transcript: true };
  const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });
  const sent = () => vi.mocked(mockGroveBench.sendMessage).mock.calls.map(([, text]) => text);

  it('no longer holds the queue', () => {
    say('go');
    messageStore.ingestEvent(SID, limit());
    messageStore.ingestEvent(SID, ended);
    messageStore.ingestEvent(SID, switched);

    say('carry on');
    say('one');
    messageStore.ingestEvent(SID, ended);

    expect(sent()).toEqual(['go', 'carry on', 'one']);
    expect(rateLimitStore.get(SID)).toBeNull();
  });

  it("leaves a queue it paused to Resume, not to the old plan's reset", () => {
    say('go');
    say('one');
    messageStore.ingestEvent(SID, limit());
    messageStore.ingestEvent(SID, ended);
    messageStore.resumeQueueAtReset(SID);
    expect(messageStore.getQueueResumeAt(SID)).not.toBeNull();

    messageStore.ingestEvent(SID, switched);

    expect(messageStore.getQueueResumeAt(SID)).toBeNull();
    expect(messageStore.queueLimitReset(SID)).toBeNull();
    expect(messageStore.isQueuePaused(SID)).toBe(true);
    expect(sent()).toEqual(['go']);
  });

  it('is gone from a history that is played back too', () => {
    messageStore.replayEvents(SID, [limit(), switched]);
    expect(rateLimitStore.get(SID)).toBeNull();
    messageStore.replayEvents(SID, [switched, limit()]);
    expect(rateLimitStore.get(SID)).not.toBeNull();
  });
});

describe('a rewind or a switch of agent while a plan waits for its /clear', () => {
  const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };
  const synced: AgentEvent = { type: 'mode_sync', mode: 'default', source: 'session' };
  const switched: AgentEvent = { type: 'agent_changed', from: 'gemini', to: 'codex', fromName: 'Gemini CLI', toName: 'Codex', transcript: false };
  const rewound: AgentEvent = { type: 'rewind', toMessageId: 'u1' };
  const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });
  const sent = () => vi.mocked(mockGroveBench.sendMessage).mock.calls.map(([, text]) => text);
  const aside = () => promptStash.list(SID).map((p) => p.text);
  const ingest = (events: AgentEvent[]) => { for (const e of events) messageStore.ingestEvent(SID, e); };
  /** What main sends meanwhile, and whether it then fails. */
  const main = (events: AgentEvent[], error?: string) => async () => {
    ingest(events);
    if (error) throw new Error(error);
  };

  beforeEach(() => {
    say('write a plan');
    ingest([{ type: 'user_message', text: 'write a plan', uuid: 'u1' }]);
    say('queued');
    messageStore.clearAndSend(SID, 'PLAN');
  });

  /** Nothing holds the thread: a new message goes, and so does Resume. */
  function expectFree() {
    expect(sent()).not.toContain('PLAN');
    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(say('something else')).toBe('sent');
    ingest([ended]);
    messageStore.resumeQueue(SID);
    expect(sent().slice(-2)).toEqual(['something else', 'queued']);
  }

  it.each([
    ['its result', ended],
    ["the agent's end", { type: 'process_exit' }],
  ] as [string, AgentEvent][])('puts the plan aside for a rewind that stops the turn, which ends with %s', async (_how, end) => {
    messageStore.setDraft(SID, 'half-typed');
    mockGroveBench.rewindSession.mockImplementationOnce(main([end, synced, rewound, synced]));
    await messageStore.executeRewind(SID, 'u1');

    expect(messageStore.getDraft(SID)).toBe('write a plan');
    expect(aside()).toEqual(['half-typed', 'PLAN']);
    expect(messageStore.promptInsertBySession[SID]).toMatchObject({ putAside: 'all', planAside: true });
    expectFree();
  });

  it('says so with nothing else to put aside', async () => {
    mockGroveBench.rewindSession.mockImplementationOnce(main([ended, synced, rewound, synced]));
    await messageStore.executeRewind(SID, 'u1');
    expect(aside()).toEqual(['PLAN']);
    expect(messageStore.promptInsertBySession[SID]).toMatchObject({ text: 'write a plan', putAside: 'all', planAside: true });
  });

  it.each([
    ['a rewind that fails', () => {
      mockGroveBench.rewindSession.mockImplementationOnce(main([ended, synced], 'git failed'));
      return messageStore.executeRewind(SID, 'u1').catch(() => {});
    }],
    ['one of the files alone', () => {
      mockGroveBench.rewindSession.mockImplementationOnce(main([ended, synced, { type: 'rewind', toMessageId: 'u1', filesOnly: true }]));
      return messageStore.executeRewind(SID, 'u1', { filesOnly: true });
    }],
    ['a switch', () => {
      mockGroveBench.switchAgent.mockImplementationOnce(main([ended, synced, switched, synced]));
      return messageStore.switchAgent(SID, 'codex', false);
    }],
    ['a switch that fails after it stopped the turn', () => {
      mockGroveBench.switchAgent.mockImplementationOnce(main([ended, synced], 'could not start'));
      return messageStore.switchAgent(SID, 'codex', false).catch(() => {});
    }],
    ['a switch during the /clear itself', () => {
      ingest([ended]);
      mockGroveBench.switchAgent.mockImplementationOnce(main([{ type: 'conversation_cleared' }, ended, synced, switched, synced]));
      return messageStore.switchAgent(SID, 'codex', false);
    }],
  ])('puts it back in the box after %s', async (_what, act) => {
    messageStore.setDraft(SID, 'half-typed');
    await act();
    expect(messageStore.getDraft(SID)).toBe('half-typed\nPLAN');
    expect(aside()).toEqual([]);
    expectFree();
  });

  it.each([
    ['still to come', [], [ended, { type: 'conversation_cleared' }, ended]],
    ['done meanwhile', [ended, { type: 'conversation_cleared' }, ended], []],
  ] as [string, AgentEvent[], AgentEvent[]][])('still sends it when the switch is refused and the turn runs on, its /clear %s', async (_when, during, after) => {
    mockGroveBench.switchAgent.mockImplementationOnce(main(during, "Codex isn't installed."));
    await messageStore.switchAgent(SID, 'codex', false).catch(() => {});
    ingest(after);

    expect(sent()).toEqual(['write a plan', '/clear', 'PLAN']);
    expect(messageStore.isQueuePaused(SID)).toBe(false);
  });
});

describe('switching agents with messages queued', () => {
  const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };
  const switched: AgentEvent = { type: 'agent_changed', from: 'claude-code', to: 'codex', fromName: 'Claude Code', toName: 'Codex', transcript: true };
  const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });
  const sent = () => vi.mocked(mockGroveBench.sendMessage).mock.calls.map(([, text]) => text);
  const waiting = () => messageStore.getQueue(SID).map((m) => m.outgoing);

  it('holds them for Resume when the switch stopped a turn, as Stop does', async () => {
    say('go');
    say('queued');
    messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' });
    mockGroveBench.switchAgent.mockImplementationOnce(async () => {
      messageStore.ingestEvent(SID, ended);
      messageStore.ingestEvent(SID, switched);
    });

    await messageStore.switchAgent(SID, 'codex', true);

    expect(mockGroveBench.switchAgent).toHaveBeenCalledWith(SID, 'codex', true);
    expect(sent()).toEqual(['go']);
    expect(waiting()).toEqual(['steer', 'queued']);
    expect(messageStore.isQueuePaused(SID)).toBe(true);
    messageStore.resumeQueue(SID);
    expect(sent().at(-1)).toBe('steer');
  });

  it('goes on as before when the switch is refused and the turn runs on', async () => {
    say('go');
    say('queued');
    mockGroveBench.switchAgent.mockRejectedValueOnce(new Error("Codex isn't installed."));

    await expect(messageStore.switchAgent(SID, 'codex', true)).rejects.toThrow("Codex isn't installed.");

    expect(messageStore.isQueuePaused(SID)).toBe(false);
    messageStore.ingestEvent(SID, ended);
    expect(sent()).toEqual(['go', 'queued']);
  });

  it('holds them when the switch fails after it stopped the turn', async () => {
    say('go');
    say('queued');
    messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' });
    mockGroveBench.switchAgent.mockImplementationOnce(async () => {
      messageStore.ingestEvent(SID, ended);
      messageStore.ingestEvent(SID, { type: 'mode_sync', mode: 'default', source: 'session' });
      throw new Error('could not start');
    });

    await expect(messageStore.switchAgent(SID, 'codex', true)).rejects.toThrow('could not start');

    expect(sent()).toEqual(['go']);
    expect(waiting()).toEqual(['steer', 'queued']);
    expect(messageStore.isQueuePaused(SID)).toBe(true);
  });

  it("isn't taken for an agent that ended by itself", () => {
    say('go');
    messageStore.ingestEvent(SID, { type: 'process_exit' });
    messageStore.ingestEvent(SID, switched);
    expect(messageStore.takeEndedAtWork(SID)).toBe(false);
  });
});

describe('a merged message with attached files and @ references', () => {
  const block = (path: string, content: string, mark = '') => `<file path="${path}" length="${content.length}"${mark}>\n${content}\n</file>`;
  const ATTACHED = ' attached="true"';
  const text = (name: string, content: string) => ({ name, content, type: 'text' as const });
  const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };

  /** Two queued messages, each with a file attached and an @ reference, the
   *  second one to a file of the same name as the first one's attachment. */
  function mergeTwo() {
    messageStore.submitMessage(SID, { displayText: 'go', outgoing: 'go' });
    messageStore.submitMessage(SID, {
      displayText: '[log.txt] see @a.ts', outgoing: `${block('log.txt', 'BOOM')}\n${block('a.ts', 'let a')}\n\nsee @a.ts`,
      typed: { text: 'see @a.ts', attachments: [text('log.txt', 'BOOM')] },
    });
    messageStore.submitMessage(SID, {
      displayText: '[notes.md] and @log.txt', outgoing: `${block('notes.md', 'a </file> b')}\n${block('log.txt', 'now')}\n\nand @log.txt`,
      typed: { text: 'and @log.txt', attachments: [text('notes.md', 'a </file> b')] },
    });
    expect(messageStore.mergeQueue(SID)).toBe(true);
  }
  const files = [{ path: 'log.txt', content: 'BOOM' }, { path: 'notes.md', content: 'a </file> b' }];
  const typed = 'see @a.ts\n\nand @log.txt';

  it('shows what was typed and the files as attachments, and gives the agent every block', () => {
    mergeTwo();
    messageStore.ingestEvent(SID, ended);

    const shown = messageStore.getMessages(SID).findLast((m) => m.kind === 'user') as ChatUserMessage;
    expect(shown.text).toBe(typed);
    expect(shown.files).toEqual(files);
    expect(vi.mocked(mockGroveBench.sendMessage).mock.calls.at(-1)![1]).toBe(
      [block('log.txt', 'BOOM', ATTACHED), block('notes.md', 'a </file> b', ATTACHED), block('a.ts', 'let a'), block('log.txt', 'now')].join('\n') + `\n\n${typed}`);
  });

  it('keeps what was pasted where it was, though it looks like a file block', () => {
    const pasted = `${block('src/a.ts', 'code')}\n\nwhat is wrong here?`;
    messageStore.submitMessage(SID, { displayText: 'go', outgoing: 'go' });
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first', typed: { text: 'first', attachments: [] } });
    messageStore.submitMessage(SID, { displayText: pasted, outgoing: pasted, typed: { text: pasted, attachments: [] } });
    expect(messageStore.mergeQueue(SID)).toBe(true);
    expect(messageStore.getQueue(SID)[0].outgoing).toBe(`first\n\n${pasted}`);
  });

  it('comes back whole after a rewind, and in Edit', async () => {
    mergeTwo();
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    const attached = files.map((f) => text(f.path, f.content));
    expect([messageStore.getDraft(SID), messageStore.getAttachments(SID)]).toEqual([typed, attached]);
    messageStore.cancelQueuedEdit(SID);

    messageStore.ingestEvent(SID, ended);
    messageStore.ingestEvent(SID, { type: 'user_message', text: vi.mocked(mockGroveBench.sendMessage).mock.calls.at(-1)![1], uuid: 'u-merged' });
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'u-merged' });
    expect(messageStore.getDraft(SID)).toBe(typed);
    await vi.waitFor(() => expect(messageStore.getAttachments(SID)).toEqual(attached));
  });
});

describe('a rewind with something in the message box', () => {
  const file = { name: 'a.txt', content: 'hi', type: 'text' as const };
  const aside = () => promptStash.list(SID).map(({ text, attachments }) => ({ text, attachments }));
  const rewindTo = (message: Partial<Extract<AgentEvent, { type: 'user_message' }>>) => {
    messageStore.ingestEvent(SID, { type: 'user_message', text: 'the old message', uuid: 'cp-1', ...message });
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'cp-1' });
  };

  it('puts it aside, files too', () => {
    messageStore.setDraft(SID, 'half-typed');
    messageStore.setAttachments(SID, [file]);
    rewindTo({});

    expect(messageStore.getDraft(SID)).toBe('the old message');
    expect(messageStore.getAttachments(SID)).toEqual([]);
    expect(aside()).toEqual([{ text: 'half-typed', attachments: [file] }]);
  });

  describe('while its attachments are read', () => {
    const shot = { images: [{ file: 'shot.png', name: 'shot.png' }] };
    const attached = { name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA', type: 'image' };
    let read: ((data: string | null) => void)[];
    beforeEach(() => {
      read = [];
      mockGroveBench.readAttachedFile.mockImplementation(() => new Promise((r) => { read.push(r); }));
    });
    afterEach(() => { mockGroveBench.readAttachedFile.mockReset(); });
    const box = () => [messageStore.getDraft(SID), messageStore.getAttachments(SID)];
    const done = () => vi.waitFor(() => expect(messageStore.isReattaching(SID)).toBe(false));

    it('has its text in the box, and saved, and adds them to what is typed on', async () => {
      rewindTo(shot);
      expect(box()).toEqual(['the old message', []]);
      expect(unsentStore.load(SID)?.text).toBe('the old message');
      expect(messageStore.isReattaching(SID)).toBe(true);
      messageStore.setDraft(SID, 'the old message, better');
      read[0]('AAAA');
      await done();
      expect(box()).toEqual(['the old message, better', [attached]]);
      expect(aside()).toEqual([]);
    });

    it('puts aside a plan that waited for its /clear, and what was typed, and still adds them', async () => {
      messageStore.ingestEvent(SID, { type: 'user_message', text: 'the old message', uuid: 'cp-1', ...shot });
      messageStore.clearAndSend(SID, 'PLAN');
      messageStore.setDraft(SID, 'half-typed');
      messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'cp-1' });
      expect(aside().map((p) => p.text).toSorted()).toEqual(['PLAN', 'half-typed']);
      read[0]('AAAA');
      await done();
      expect(box()).toEqual(['the old message', [attached]]);
    });

    it("waits no longer when they can't be read", async () => {
      rewindTo(shot);
      read[0](null);
      await done();
      expect(box()).toEqual(['the old message', []]);
    });

    it('puts them aside when another rewind took the box meanwhile', async () => {
      rewindTo(shot);
      rewindTo({ text: 'an older one', uuid: 'cp-1', images: [{ file: 'two.png', name: 'two.png' }] });
      read[1]('BBBB');
      await done();
      expect(box()).toMatchObject(['an older one', [{ name: 'two.png' }]]);
      read[0]('AAAA');
      await vi.waitFor(() => expect(aside()).toHaveLength(2));
      expect(aside()).toEqual([{ text: '', attachments: [attached] }, { text: 'the old message', attachments: [] }]);
      expect(messageStore.getAttachments(SID)).toHaveLength(1);
    });

    it('keeps them out of a queued message opened meanwhile', async () => {
      messageStore.setIsRunning(SID, true);
      messageStore.submitMessage(SID, { displayText: 'queued', outgoing: 'queued' });
      rewindTo(shot);
      messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
      read[0]('AAAA');
      await done();
      expect(box()).toEqual(['queued', []]);
      messageStore.cancelQueuedEdit(SID);
      expect(box()).toEqual(['the old message', [attached]]);
    });

    it('leaves nothing behind when the thread is deleted meanwhile', async () => {
      rewindTo(shot);
      messageStore.destroySession(SID);
      expect(messageStore.isReattaching(SID)).toBe(false);
      read[0]('AAAA');
      await new Promise((r) => { setTimeout(r); });
      unsentStore.flush();
      expect(box()).toEqual(['', []]);
      expect(unsentStore.loadThreads()).toEqual({});
      expect(aside()).toEqual([]);
    });
  });

  it('puts aside the draft behind a queued message being edited, and leaves the edit', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'queued', outgoing: 'queued' });
    messageStore.setDraft(SID, 'half-typed');
    messageStore.setAttachments(SID, [file]);
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    rewindTo({});

    expect(messageStore.getDraft(SID)).toBe('queued');
    expect(aside()).toEqual([{ text: 'half-typed', attachments: [file] }]);
    messageStore.cancelQueuedEdit(SID);
    expect(messageStore.getDraft(SID)).toBe('the old message');
    expect(messageStore.getAttachments(SID)).toEqual([]);
  });

  it('puts nothing aside for an empty box', () => {
    rewindTo({});
    expect(aside()).toEqual([]);
  });

  it('leaves the box alone when an old rewind is played back', () => {
    const old: AgentEvent[] = [{ type: 'user_message', text: 'first', uuid: 'cp-1' }, { type: 'rewind', toMessageId: 'cp-1' }];
    const box = () => [messageStore.getDraft(SID), messageStore.getAttachments(SID)];
    messageStore.setDraft(SID, 'half-typed');
    messageStore.replayEvents(SID, old);
    expect(box()).toEqual(['half-typed', []]);

    // Nor is its text put beside files, or in an empty box.
    messageStore.setDraft(SID, '');
    messageStore.setAttachments(SID, [file]);
    messageStore.replayEvents(SID, old);
    expect(box()).toEqual(['', [file]]);
    messageStore.setAttachments(SID, []);
    messageStore.replayEvents(SID, old);
    expect(box()).toEqual(['', []]);
  });
});

describe('a message the usage limit turned away', () => {
  const RESET = 1_800_000_060;
  beforeEach(() => { vi.useFakeTimers({ now: 1_800_000_000_000 }); });
  // The check for due queues runs until none is left.
  afterEach(() => {
    messageStore.destroyAllSessions();
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
  });

  const limit: AgentEvent = { type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESET };
  const notice: AgentEvent = { type: 'assistant_text', text: "You've hit your limit", uuid: 'n1', limitNotice: true };
  const failed: AgentEvent = { type: 'result', subtype: 'success', isError: true };
  const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };
  const file = { name: 'a.txt', content: 'hi', type: 'text' as const };
  const withFile = { displayText: '[a.txt] fix it', outgoing: '<file path="a.txt" length="2">\nhi\n</file>\n\nfix it', typed: { text: 'fix it', attachments: [file] } };
  const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });
  const calls = () => vi.mocked(mockGroveBench.sendMessage).mock.calls;
  const waiting = () => messageStore.getQueue(SID).map((m) => m.outgoing);
  const shown = () => messageStore.getMessages(SID).flatMap((m) => (m.kind === 'user' ? [m.text] : []));
  /** Main has logged the message sent last, as `uuid`. */
  const logged = (uuid: string) => messageStore.ingestEvent(SID, { type: 'user_message', text: calls().at(-1)![1], uuid });
  const turnedAway = (uuid: string) => {
    logged(uuid);
    for (const e of [limit, notice, failed]) messageStore.ingestEvent(SID, e);
  };

  it('goes back to the front of the paused queue, whole, and leaves the thread', () => {
    messageStore.submitMessage(SID, withFile);
    say('queued');
    messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' });
    turnedAway('u1');

    expect(waiting()).toEqual([withFile.outgoing, 'steer', 'queued']);
    expect(messageStore.getQueue(SID)[0]).toMatchObject({ typed: withFile.typed, turnedAway: ['u1'] });
    expect(messageStore.isQueuePaused(SID)).toBe(true);
    expect(messageStore.queueLimitReset(SID)).toBe(RESET);
    expect(calls()).toHaveLength(1);
    expect(shown()).toEqual([]);
  });

  it('goes by itself at the reset when asked to, taking the place of the first try', () => {
    sessionStore.sessions = [{ id: SID, branch: 'b', repoPath: '/r', status: 'running' }];
    say('fix it');
    turnedAway('u1');
    messageStore.resumeQueueAtReset(SID);
    vi.advanceTimersByTime(60_000);
    expect(calls()).toHaveLength(1);
    vi.advanceTimersByTime(80_000);

    expect(calls().map((c) => c[1])).toEqual(['fix it', 'fix it']);
    expect(calls()[1][4]).toMatchObject({ replaces: ['u1'] });
    expect(shown()).toEqual(['fix it']);
    expect(waiting()).toEqual([]);
  });

  it.each([
    ['text', { type: 'assistant_text', text: 'On it', uuid: 'a1' }],
    ['streamed text', { type: 'partial_text', text: 'On' }],
    ['thinking', { type: 'thinking', thinking: 'hm', uuid: 'a1' }],
    ['a tool call', { type: 'assistant_tool_use', toolName: 'Bash', toolInput: {}, toolUseId: 't1', uuid: 'a1' }],
  ] as [string, AgentEvent][])("isn't sent again once the agent answered with %s", (_what, answer) => {
    say('fix it');
    logged('u1');
    for (const e of [answer, limit, notice, failed]) messageStore.ingestEvent(SID, e);

    expect(waiting()).toEqual([]);
    expect(shown()).toEqual(['fix it']);
  });

  it("isn't put back for another failure, a stop, or when it was a command", () => {
    say('fix it');
    logged('u1');
    messageStore.ingestEvent(SID, failed);
    expect(waiting()).toEqual([]);

    say('again');
    messageStore.ingestEvent(SID, limit);
    messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
    messageStore.ingestEvent(SID, failed);
    expect(waiting()).toEqual([]);

    messageStore.submitCommand(SID, '/compact');
    messageStore.ingestEvent(SID, failed);
    expect(waiting()).toEqual([]);
  });

  /** Steer `text` into the turn; the agent reads it. */
  const steer = (msg: Parameters<typeof messageStore.submitSteer>[1]): AgentEvent => {
    messageStore.submitSteer(SID, msg);
    const { id } = messageStore.getSteers(SID).at(-1)!;
    messageStore.steersBySession = { [SID]: messageStore.getSteers(SID).map((s) => ({ ...s, phase: 'sent' as const })) };
    const read: AgentEvent = { type: 'user_message', text: msg.outgoing, uuid: id, steer: true };
    messageStore.ingestEvent(SID, read);
    return read;
  };

  it('brings the steers the agent read meanwhile back behind it, and each goes again in place of its first try', () => {
    say('go');
    say('queued');
    logged('u1');
    const events = [steer(withFile), steer({ displayText: 'and this', outgoing: 'and this' })];
    const [first, second] = events.map((e) => (e as { uuid: string }).uuid);
    expect(shown()).toEqual(['go', 'fix it', 'and this']);
    for (const e of [limit, notice, failed]) messageStore.ingestEvent(SID, e);

    expect(waiting()).toEqual(['go', withFile.outgoing, 'and this', 'queued']);
    expect(messageStore.getQueue(SID)[1].typed).toEqual(withFile.typed);
    expect(shown()).toEqual([]);

    // The log still has them, should Grove Bench close now.
    messageStore.replayEvents(SID, [{ type: 'user_message', text: 'go', uuid: 'u1' }, ...events, limit, notice, failed]);
    expect(shown()).toEqual([]);

    for (let i = 0; i < 3; i++) {
      messageStore.resumeQueue(SID);
      messageStore.ingestEvent(SID, ended);
    }
    expect(calls().slice(1).map((c) => [c[1], c[4]])).toEqual([
      ['go', { ...SENT, replaces: ['u1'] }], [withFile.outgoing, { ...SENT, replaces: [first] }], ['and this', { ...SENT, replaces: [second] }],
    ]);
  });

  const unread = (uuid: string) => messageStore.ingestEvent(SID, { type: 'steer_returned', steers: [{ uuid, text: uuid }] });

  it('stays ahead of the steers the agent never read, which come back after it in their order', () => {
    say('fix it');
    say('queued');
    logged('u1');
    steer({ displayText: 'read', outgoing: 'read' });
    for (const e of [limit, notice, failed]) messageStore.ingestEvent(SID, e);
    unread('s1');
    unread('s2');
    expect(waiting()).toEqual(['fix it', 'read', 's1', 's2', 'queued']);
  });

  it('goes ahead of a steer that came back before the turn ended', () => {
    say('fix it');
    say('queued');
    logged('u1');
    unread('s1');
    for (const e of [limit, notice, failed]) messageStore.ingestEvent(SID, e);
    unread('s2');
    expect(waiting()).toEqual(['fix it', 's1', 's2', 'queued']);
  });

  it("doesn't go ahead of a steer of a later turn", () => {
    say('fix it');
    turnedAway('u1');
    say('something else');
    logged('u2');
    unread('s1');
    expect(waiting()).toEqual(['s1', 'fix it']);
  });

  it('leaves a steer in the thread once the agent answered', () => {
    say('go');
    logged('u1');
    steer({ displayText: 'and this', outgoing: 'and this' });
    for (const e of [{ type: 'assistant_text', text: 'On it', uuid: 'a1' } as AgentEvent, limit, notice, failed]) messageStore.ingestEvent(SID, e);
    expect(waiting()).toEqual([]);
    expect(shown()).toEqual(['go', 'and this']);
  });

  it("waits once, however often it is tried before the reset", () => {
    messageStore.submitMessage(SID, withFile);
    turnedAway('u1');
    messageStore.resumeQueue(SID);
    turnedAway('u2');
    // Typed and attached again by hand.
    messageStore.submitMessage(SID, withFile);
    expect(calls().at(-1)![4]).toMatchObject({ replaces: ['u2'] });
    turnedAway('u3');

    expect(messageStore.getQueue(SID)).toMatchObject([{ outgoing: withFile.outgoing, turnedAway: ['u3'] }]);
    expect(shown()).toEqual([]);
  });

  it('leaves the queue when the user sends the same again and it goes through', () => {
    say('fix it');
    turnedAway('u1');
    say('something else');
    messageStore.ingestEvent(SID, ended);
    expect(waiting()).toEqual(['fix it']);
    say('fix it');
    messageStore.ingestEvent(SID, ended);
    expect(waiting()).toEqual([]);
  });

  it("isn't shown twice after a restart: the log still has the first try", () => {
    say('fix it');
    const uuid = String(calls()[0][4]!.uuid);
    turnedAway(uuid);
    // The next run: the queue from storage, the thread from main's log.
    messageStore.queuedBySession = loadQueues();
    messageStore.messagesBySession = {};
    messageStore.replayEvents(SID, [{ type: 'user_message', text: 'hello', uuid: 'u0' }, { type: 'user_message', text: 'fix it', uuid }, limit, notice, failed]);

    expect(waiting()).toEqual(['fix it']);
    expect(shown()).toEqual(['hello']);
  });

  it('still takes the place of its first try once edited or merged', () => {
    say('fix it');
    say('queued');
    turnedAway('u1');
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    say('fix it, please');
    messageStore.mergeQueue(SID);
    messageStore.resumeQueue(SID);

    expect(calls().at(-1)![1]).toBe('fix it, please\n\nqueued');
    expect(calls().at(-1)![4]).toMatchObject({ replaces: ['u1'] });
  });

  it("puts back a plan sent after /clear, and a new thread's first message", () => {
    messageStore.clearAndSend(SID, 'PLAN');
    messageStore.ingestEvent(SID, { type: 'conversation_cleared' });
    messageStore.ingestEvent(SID, ended);
    turnedAway('u1');
    expect(waiting()).toEqual(['PLAN']);
    messageStore.clearQueue(SID);

    messageStore.addSentMessage(SID, withFile);
    messageStore.ingestEvent(SID, { type: 'user_message', text: withFile.outgoing, uuid: 'u2' });
    messageStore.ingestEvent(SID, failed);
    expect(messageStore.getQueue(SID)).toMatchObject([{ ...withFile, turnedAway: ['u2'] }]);
  });
});

describe('a queued message changed in the box when something else happens', () => {
  const file = { name: 'a.txt', content: 'hi', type: 'text' as const };
  const image = { name: 'a.png', dataUrl: 'data:image/png;base64,AAAA', type: 'image' as const };
  const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });
  const waiting = () => messageStore.getQueue(SID).map((m) => m.outgoing);
  const idOf = (text: string) => messageStore.getQueue(SID).find((m) => m.outgoing === text)!.id;
  const saved = () => (loadQueues()[SID] ?? []).map((m) => m.outgoing);

  beforeEach(() => {
    messageStore.setIsRunning(SID, true);
    for (const text of ['one', 'two']) say(text);
    messageStore.setDraft(SID, 'my draft');
    messageStore.editQueuedMessage(SID, idOf('one'));
  });

  it('is saved with its files', () => {
    messageStore.setDraft(SID, 'one, fixed ');
    messageStore.setAttachments(SID, [file, image]);
    messageStore.editQueuedMessage(SID, idOf('two'));
    expect(messageStore.getQueue(SID)[0]).toMatchObject({
      displayText: '[a.txt, a.png] one, fixed',
      outgoing: '<file path="a.txt" length="2" attached="true">\nhi\n</file>\n\none, fixed',
      images: [{ data: 'AAAA', mediaType: 'image/png', name: 'a.png' }],
      typed: { text: 'one, fixed', attachments: [file, image] },
    });
  });

  it.each([
    ['Edit on another', () => messageStore.editQueuedMessage(SID, idOf('two')), ['one', 'two']],
    ['Merge', () => messageStore.mergeQueue(SID), ['one\n\ntwo']],
  ])('is left as it was by %s once the box is emptied', (_what, act, left) => {
    messageStore.setDraft(SID, ' ');
    act();
    expect(waiting()).toEqual(left);
  });

  it.each([
    ['Remove', () => messageStore.removeQueuedMessage(SID, idOf('one'))],
    ['Clear queue', () => messageStore.clearQueue(SID)],
  ])('comes back as changed with Undo of %s', (_what, act) => {
    messageStore.setDraft(SID, 'one, fixed');
    act();
    expect(messageStore.getDraft(SID)).toBe('my draft');
    messageStore.undoQueueChange(SID);
    expect(waiting()).toEqual(['one, fixed', 'two']);
  });

  it('is put aside when Undo splits the merge it is of', () => {
    messageStore.mergeQueue(SID);
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    messageStore.setDraft(SID, 'both, fixed');
    messageStore.undoQueueChange(SID);
    expect(waiting()).toEqual(['one', 'two']);
    expect(messageStore.getDraft(SID)).toBe('my draft');
    expect(promptStash.list(SID).map((p) => p.text)).toEqual(['both, fixed']);
  });

  it('is put aside when it is something that never waits in the queue', () => {
    messageStore.setDraft(SID, '!npm test');
    messageStore.mergeQueue(SID);
    expect(waiting()).toEqual(['one\n\ntwo']);
    expect(promptStash.list(SID).map((p) => p.text)).toEqual(['!npm test']);
  });

  it("isn't merged once changed into a command", () => {
    messageStore.setDraft(SID, '/clear');
    expect(messageStore.mergeQueue(SID)).toBe(false);
    expect(messageStore.getQueue(SID)).toMatchObject([{ outgoing: '/clear', isCommand: true }, { outgoing: 'two' }]);
    expect(messageStore.getDraft(SID)).toBe('my draft');
  });

  it('is saved for a restart as it is in the box, until Cancel', () => {
    messageStore.setDraft(SID, 'one, fixed');
    window.dispatchEvent(new Event('pagehide'));
    expect(saved()).toEqual(['one, fixed', 'two']);
    expect(waiting()).toEqual(['one', 'two']);

    messageStore.cancelQueuedEdit(SID);
    expect(saved()).toEqual(['one', 'two']);
  });

  it('is saved within a second or so, in case of a crash', () => {
    vi.useFakeTimers();
    try {
      messageStore.setAttachments(SID, []);
      window.dispatchEvent(new Event('pagehide'));
      messageStore.setDraft(SID, 'one, fixed');
      vi.advanceTimersByTime(1000);
      expect(saved()).toEqual(['one, fixed', 'two']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a steer given back unread, open in the box when the agent reads it after all', () => {
  const file = { name: 'a.txt', content: 'hi', type: 'text' as const };
  const read: AgentEvent = { type: 'user_message', text: 'steer', uuid: 'u-steer', steer: true };

  beforeEach(() => {
    messageStore.setIsRunning(SID, true);
    messageStore.ingestEvent(SID, { type: 'steer_returned', steers: [{ uuid: 'u-steer', text: 'steer' }], stopped: true });
    messageStore.setDraft(SID, 'my draft');
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
  });

  it('puts the draft back in the box', () => {
    messageStore.ingestEvent(SID, read);
    expect(messageStore.getDraft(SID)).toBe('my draft');
    expect(messageStore.promptInsertBySession[SID]).toMatchObject({ text: 'my draft', replace: true });
    expect(messageStore.promptInsertBySession[SID].putAside).toBeUndefined();
    expect(promptStash.list(SID)).toEqual([]);

    // Enter queues the draft, as a message of its own.
    messageStore.submitMessage(SID, { displayText: 'my draft', outgoing: 'my draft' });
    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['my draft']);
  });

  it.each([
    ['text', () => messageStore.setDraft(SID, 'steer, fixed'), { text: 'steer, fixed', attachments: [] }],
    ['files', () => messageStore.setAttachments(SID, [file]), { text: 'steer', attachments: [file] }],
  ])('puts it aside when its %s was changed', (_what, change, aside) => {
    change();
    messageStore.ingestEvent(SID, read);
    expect(messageStore.getDraft(SID)).toBe('my draft');
    expect(messageStore.getAttachments(SID)).toEqual([]);
    expect(messageStore.promptInsertBySession[SID].putAside).toBe('all');
    expect(promptStash.list(SID)).toMatchObject([aside]);
  });
});

describe('undoing a queue change after something else happened', () => {
  const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };
  const failed: AgentEvent = { type: 'result', subtype: 'error_during_execution', isError: true, errors: ['401'] };
  const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });
  const sent = () => vi.mocked(mockGroveBench.sendMessage).mock.calls.map(([, text]) => text);
  const waiting = () => messageStore.getQueue(SID).map((m) => m.outgoing);
  const idOf = (text: string) => messageStore.getQueue(SID).find((m) => m.outgoing === text)!.id;

  beforeEach(() => {
    say('go');
    for (const text of ['a', 'b', 'c']) say(text);
  });

  it.each([
    ['a Stop', () => messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true })],
    ['a failed turn', () => messageStore.ingestEvent(SID, failed)],
    ['the agent ending', () => messageStore.ingestEvent(SID, { type: 'process_exit' })],
  ])('brings the queue back paused after %s, and sends nothing', (_what, happen) => {
    messageStore.clearQueue(SID);
    happen();
    messageStore.undoQueueChange(SID);

    expect(waiting()).toEqual(['a', 'b', 'c']);
    expect(messageStore.isQueuePaused(SID)).toBe(true);
    expect(sent()).toEqual(['go']);
  });

  it('leaves the queue going when the user resumed it since', () => {
    messageStore.removeQueuedMessage(SID, idOf('c'));
    messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
    messageStore.resumeQueue(SID);
    messageStore.undoQueueChange(SID);

    expect(messageStore.isQueuePaused(SID)).toBe(false);
    expect(waiting()).toEqual(['b', 'c']);
  });

  it('keeps what was edited and moved since, and puts the message back where it was', () => {
    messageStore.removeQueuedMessage(SID, idOf('b'));
    messageStore.editQueuedMessage(SID, idOf('c'));
    say('c, fixed');
    say('d');
    messageStore.moveQueuedMessage(SID, idOf('d'), -1);
    messageStore.undoQueueChange(SID);

    expect(waiting()).toEqual(['a', 'b', 'd', 'c, fixed']);
  });

  it("doesn't bring back a steer the agent read after all", () => {
    messageStore.ingestEvent(SID, { type: 'steer_returned', steers: [{ uuid: 'u-steer', text: 'steer' }], stopped: true });
    messageStore.removeQueuedMessage(SID, idOf('a'));
    messageStore.ingestEvent(SID, { type: 'user_message', text: 'steer', uuid: 'u-steer', steer: true });
    messageStore.undoQueueChange(SID);

    expect(waiting()).toEqual(['a', 'b', 'c']);
  });

  const limitHit: AgentEvent[] = [
    { type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.now() / 1000 + 3600 },
    { type: 'result', subtype: 'success', isError: true },
  ];

  it.each([
    ['one removed', () => messageStore.removeQueuedMessage(SID, idOf('a'))],
    ['a cleared queue', () => messageStore.clearQueue(SID)],
    ['a merge', () => messageStore.mergeQueue(SID)],
  ])('puts %s back behind a message the usage limit returned since', (_what, change) => {
    change();
    for (const e of limitHit) messageStore.ingestEvent(SID, e);
    messageStore.undoQueueChange(SID);

    expect(waiting()).toEqual(['go', 'a', 'b', 'c']);
  });

  it('puts one back behind a steer that missed the turn', () => {
    messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' });
    messageStore.removeQueuedMessage(SID, idOf('a'));
    messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
    messageStore.undoQueueChange(SID);

    expect(waiting()).toEqual(['steer', 'a', 'b', 'c']);
  });

  it("doesn't bring back a Continue that was dismissed since", () => {
    messageStore.removeQueuedMessage(SID, idOf('a'));
    messageStore.continueCutOff(SID);
    messageStore.dismissCutOff(SID);
    messageStore.undoQueueChange(SID);

    expect(waiting()).toEqual(['a', 'b', 'c']);
  });

  it('still splits a merge again, ahead of what was queued since', () => {
    messageStore.mergeQueue(SID);
    say('d');
    messageStore.undoQueueChange(SID);

    expect(waiting()).toEqual(['a', 'b', 'c', 'd']);
    messageStore.ingestEvent(SID, ended);
    expect(sent()).toEqual(['go', 'a']);
  });
});

describe('a turn that ends with a steer in its hold', () => {
  const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });
  const sent = () => vi.mocked(mockGroveBench.sendMessage).mock.calls.map(([, text]) => text);

  it('saves it meanwhile, ahead of the queue, in case Grove Bench closes', () => {
    const saved = () => (loadQueues()[SID] ?? []).map((m) => [m.outgoing, m.typed?.text]);
    say('go');
    logLastSent();
    say('queued');
    messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer', typed: { text: 'steer', attachments: [] } });
    expect(saved()).toEqual([['steer', 'steer'], ['queued', undefined]]);

    messageStore.takeBackSteer(SID, messageStore.getSteers(SID)[0].id);
    expect(saved()).toEqual([['queued', undefined]]);
  });

  it('saves it until the agent has read it, and then no longer', async () => {
    vi.useFakeTimers();
    try {
      mockGroveBench.steerMessage.mockResolvedValueOnce('steered');
      say('go');
      logLastSent();
      messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' });
      const [{ id }] = messageStore.getSteers(SID);
      expect(loadQueues()[SID]).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(TAKE_BACK_MS);
      // Grove Bench may close before the agent reads it.
      expect(loadQueues()[SID]).toMatchObject([{ outgoing: 'steer', notRead: true, steerUuid: id }]);
      messageStore.ingestEvent(SID, { type: 'user_message', text: 'steer', uuid: id, steer: true });
      expect(loadQueues()[SID]).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds the steer when the turn failed, as it does the queue', () => {
    say('go');
    messageStore.submitSteer(SID, { displayText: 'steer', outgoing: 'steer' });
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'error_during_execution', isError: true, errors: ['401'] });

    expect(sent()).toEqual(['go']);
    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['steer']);
    expect(messageStore.isQueuePaused(SID)).toBe(true);
  });
});

describe('Resume straight after Stop, before the stopped turn reports', () => {
  const ended: AgentEvent = { type: 'result', subtype: 'success', isError: false };
  const synced: AgentEvent = { type: 'mode_sync', mode: 'default', source: 'session' };
  const init: AgentEvent = { type: 'system_init', sessionId: 'p1', model: 'opus', tools: [] };
  const say = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });
  const sent = () => vi.mocked(mockGroveBench.sendMessage).mock.calls.map(([, text]) => text);

  beforeEach(() => {
    for (const text of ['go', 'a', 'b']) say(text);
    messageStore.markSessionStopped(SID, { byUser: true, keepBackground: true });
  });

  it.each([
    ['before main says the stop is done', [ended, synced]],
    ['after', [synced, ended]],
  ])('sends one message, and still shows its turn, when that comes %s', (_when, events) => {
    messageStore.resumeQueue(SID);
    for (const e of events) messageStore.ingestEvent(SID, e);

    expect(sent()).toEqual(['go', 'a']);
    expect(messageStore.getIsRunning(SID)).toBe(true);
    messageStore.ingestEvent(SID, init);
    messageStore.ingestEvent(SID, ended);
    expect(sent()).toEqual(['go', 'a', 'b']);
  });

  it("ends the new turn on its own result when the stopped one never reports", () => {
    messageStore.resumeQueue(SID);
    for (const e of [synced, init, ended]) messageStore.ingestEvent(SID, e);
    expect(sent()).toEqual(['go', 'a', 'b']);
  });

  // An agent that says it has started only once (ACP), so nothing but main's
  // copy of the message marks its turn.
  const logged = (text: string): AgentEvent => ({ type: 'user_message', text, uuid: `u-${text}` });

  it('ends the new turn on its own result when the stopped prompt never reached the agent', () => {
    for (const e of [logged('go'), synced]) messageStore.ingestEvent(SID, e);
    messageStore.resumeQueue(SID);
    messageStore.ingestEvent(SID, logged('a'));

    messageStore.ingestEvent(SID, ended);
    expect(sent()).toEqual(['go', 'a', 'b']);
    messageStore.ingestEvent(SID, logged('b'));
    messageStore.ingestEvent(SID, ended);
    expect(messageStore.getIsRunning(SID)).toBe(false);
  });

  it('and when the pane reads the history again before that result', () => {
    messageStore.resumeQueue(SID);
    messageStore.clearSession(SID);
    messageStore.replayEvents(SID, [logged('go'), logged('a')]);
    messageStore.applyTurnState(SID, { midTurn: true, pendingPromptIds: [], agentLive: true }, true);

    messageStore.ingestEvent(SID, ended);
    expect(sent()).toEqual(['go', 'a', 'b']);
  });

  it("keeps the new turn going on the stopped one's result, come after main had the message", () => {
    messageStore.resumeQueue(SID);
    messageStore.ingestEvent(SID, logged('a'));
    messageStore.ingestEvent(SID, { ...ended, overtaken: true });
    expect(sent()).toEqual(['go', 'a']);
    expect(messageStore.getIsRunning(SID)).toBe(true);
    messageStore.ingestEvent(SID, ended);
    expect(sent()).toEqual(['go', 'a', 'b']);
  });

  it("leaves the stopped turn's late result out when reopened, as it does live", () => {
    const events: AgentEvent[] = [logged('go'), logged('a'), { ...ended, overtaken: true, totalCostUsd: 9 }];
    messageStore.clearSession(SID);
    messageStore.replayEvents(SID, events);
    expect(messageStore.getMessages(SID).map((m) => m.kind)).toEqual(['user', 'user']);
  });

  it('takes the result of a turn that had just ended when Stop came, and the next one', () => {
    for (const e of [ended, synced]) messageStore.ingestEvent(SID, e);
    expect(messageStore.getIsRunning(SID)).toBe(false);
    messageStore.resumeQueue(SID);
    messageStore.ingestEvent(SID, logged('a'));
    messageStore.ingestEvent(SID, ended);
    expect(sent()).toEqual(['go', 'a', 'b']);
  });

  it('counts the stopped result as an end when nothing was sent since', () => {
    messageStore.ingestEvent(SID, ended);
    messageStore.resumeQueue(SID);
    messageStore.ingestEvent(SID, ended);
    expect(sent()).toEqual(['go', 'a', 'b']);
  });
});

describe('a tool call id used again (an agent that restarted)', () => {
  const ev = (e: Record<string, unknown>) => e as unknown as AgentEvent;
  const call = (name: string) => ev({ type: 'assistant_tool_use', toolName: name, toolInput: {}, toolUseId: 't1', uuid: name });
  const asks = (requestId: string) => ev({ type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: 't1', requestId });
  const before = [
    ev({ type: 'user_message', text: 'one', uuid: 'u1' }), call('first'), asks('r1'),
    ev({ type: 'permission_resolved', requestId: 'r1', toolUseId: 't1', decision: 'allow' }),
    ev({ type: 'tool_result', toolUseId: 't1', content: 'old' }), ev({ type: 'result', subtype: 'success', isError: false }),
    ev({ type: 'user_message', text: 'two', uuid: 'u2' }),
    call('second'), asks('r2'), ev({ type: 'tool_update', toolUseId: 't1', toolInput: { command: 'new' } }),
  ];
  const done = ev({ type: 'tool_result', toolUseId: 't1', content: 'new' });
  const of = (kind: string) => messageStore.getMessages(SID).filter((m) => m.kind === kind);
  const live = (events: AgentEvent[]) => { for (const e of events) messageStore.ingestEvent(SID, e); };

  it.each([['live', live], ['reopened', (events: AgentEvent[]) => messageStore.replayEvents(SID, events)]] as const)('changes only the newest call and its prompt, %s', (_how, ingest) => {
    ingest(before);
    expect(of('tool_call')).toMatchObject([
      { toolName: 'first', toolInput: {}, result: 'old', awaitingPermission: false },
      { toolName: 'second', toolInput: { command: 'new' }, pending: true, awaitingPermission: true },
    ]);
    expect(of('permission')).toMatchObject([
      { requestId: 'r1', toolInput: {} }, { requestId: 'r2', toolInput: { command: 'new' }, resolved: false },
    ]);
    ingest([done]);
    // A replay is a batch of its own: its result waits for the call.
    if (ingest !== live) {
      messageStore.clearSession(SID);
      ingest([...before, done]);
    }
    expect(of('tool_call')).toMatchObject([{ result: 'old' }, { result: 'new', pending: false }]);
    expect(of('permission')).toMatchObject([{ decision: 'allow' }, { resolved: true, decision: 'allow' }]);
  });
});

describe('loadOlderEvents replays only messages', () => {
  const ID = 'older-page';
  const ev = (e: Record<string, unknown>) => e as unknown as AgentEvent;
  const init = (model: string) => ev({ type: 'system_init', sessionId: 'p', model, tools: [] });
  const user = (uuid: string, text: string) => ev({ type: 'user_message', text, uuid });
  const toolUse = (toolUseId: string) => ev({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'ls' }, toolUseId, uuid: `a-${toolUseId}` });
  const toolResult = (toolUseId: string, content: string) => ev({ type: 'tool_result', toolUseId, content });
  const result = () => ev({ type: 'result', subtype: 'success', isError: false });

  function newerPage(events: AgentEvent[], startIndex: number) {
    messageStore.replayEvents(ID, events, undefined, startIndex);
    messageStore.setPagination(ID, startIndex + events.length, startIndex);
  }
  function olderPage(events: AgentEvent[], startIndex = 0) {
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({ events, totalCount: 999, startIndex } as never);
  }
  const toolCall = (toolUseId: string) => messageStore.getMessages(ID).find((m) => m.kind === 'tool_call' && m.toolUseId === toolUseId) as
    { pending?: boolean; result?: string } | undefined;

  afterEach(() => messageStore.destroySession(ID));

  it('leaves an idle conversation idle, on its current mode and model', async () => {
    newerPage([init('opus-new'), ev({ type: 'mode_sync', mode: 'acceptEdits', source: 'session' }), user('u2', 'latest'), result()], 200);
    // The older page ends mid-turn, on an earlier mode and model.
    olderPage([init('old-model'), ev({ type: 'mode_sync', mode: 'plan', source: 'session' }), user('u1', 'earlier'), toolUse('t9')]);

    await messageStore.loadOlderEvents(ID);

    expect(messageStore.getIsRunning(ID)).toBe(false);
    expect(messageStore.getMode(ID)).toBe('acceptEdits');
    expect(messageStore.getModel(ID)).toBe('opus-new');
    const texts = messageStore.getMessages(ID).filter((m) => m.kind === 'user').map((m) => (m as { text: string }).text);
    expect(texts).toEqual(['earlier', 'latest']);
    // Cut off before the newer page began: not still running.
    expect(toolCall('t9')?.pending).toBe(false);
  });

  it('keeps a live permission prompt open', async () => {
    newerPage([init('opus'), user('u2', 'do it'), toolUse('t5')], 200);
    messageStore.ingestEvent(ID, ev({ type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: 't5', requestId: 'r5' }));
    expect(messageStore.needsInput(ID)).toBe(true);
    // The older page ends with a finished turn.
    olderPage([user('u1', 'before'), result()]);

    await messageStore.loadOlderEvents(ID);

    expect(messageStore.getIsRunning(ID)).toBe(true);
    expect(messageStore.needsInput(ID)).toBe(true);
  });

  it('gives a tool call in the older page its result from the newer page', async () => {
    // The newer page starts with the result of a call made just before it.
    newerPage([toolResult('t1', 'file-a\nfile-b'), result(), user('u2', 'next')], 200);
    olderPage([user('u1', 'list files'), toolUse('t1')]);

    await messageStore.loadOlderEvents(ID);

    expect(toolCall('t1')).toMatchObject({ pending: false, result: 'file-a\nfile-b' });
  });

  it('carries an unmatched result on to the page that holds its call', async () => {
    newerPage([toolResult('t1', 'done'), user('u3', 'next')], 400);
    olderPage([user('u2', 'middle')], 200);
    await messageStore.loadOlderEvents(ID, 200);
    olderPage([user('u1', 'first'), toolUse('t1')], 0);
    await messageStore.loadOlderEvents(ID, 200);

    expect(toolCall('t1')).toMatchObject({ result: 'done' });
  });

  it('answers a permission prompt in the older page as the newer page did', async () => {
    newerPage([ev({ type: 'permission_resolved', requestId: 'r1', toolUseId: 't1', decision: 'allow' }), toolResult('t1', 'ok'), result(), user('u2', 'next')], 200);
    olderPage([user('u1', 'go'), toolUse('t1'), ev({ type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: 't1', requestId: 'r1' })]);

    await messageStore.loadOlderEvents(ID);

    const perm = messageStore.getMessages(ID).find((m) => m.kind === 'permission') as { resolved?: boolean; decision?: string };
    expect(perm).toMatchObject({ resolved: true, decision: 'allow' });
  });

  it('fills in a call in the older page as the newer page did', async () => {
    newerPage([ev({ type: 'tool_update', toolUseId: 't1', toolName: 'npm test' }), toolResult('t1', 'ok'), result(), user('u2', 'next')], 200);
    olderPage([user('u1', 'go'), toolUse('t1')]);

    await messageStore.loadOlderEvents(ID);

    expect(toolCall('t1')).toMatchObject({ toolName: 'npm test', result: 'ok' });
  });

  it('settles the MCP question, limit and cut-off in the older page as the newer page did', async () => {
    newerPage([
      ev({ type: 'elicitation_resolved', requestId: 'e1', action: 'accept' }),
      ev({ type: 'limit_resolved', requestId: 'l1', decision: 'continue' }),
      ev({ type: 'turn_cut_off_dismissed' }), user('u2', 'next'), result(),
    ], 200);
    olderPage([
      user('u1', 'go'),
      ev({ type: 'elicitation_request', requestId: 'e1', request: { serverName: 'docs', message: 'Which?' } }),
      ev({ type: 'limit_request', requestId: 'l1', limit: { kind: 'cost', usd: 1 }, used: 1 }),
      ev({ type: 'turn_cut_off', reason: 'quit' }),
    ]);

    await messageStore.loadOlderEvents(ID);

    const of = (kind: string) => messageStore.getMessages(ID).find((m) => m.kind === kind);
    expect(of('elicitation')).toMatchObject({ resolved: true, action: 'accept' });
    expect(of('limit')).toMatchObject({ resolved: true, decision: 'continue' });
    expect(of('cut_off')).toMatchObject({ dismissed: true });
  });

  it('leaves a cut-off that a prompt answered alone when a later one was dismissed', async () => {
    newerPage([user('u2', 'next'), ev({ type: 'turn_cut_off', reason: 'quit' })], 200);
    messageStore.dismissCutOff(ID);
    messageStore.ingestEvent(ID, ev({ type: 'turn_cut_off_dismissed' }));
    olderPage([user('u1', 'go'), ev({ type: 'turn_cut_off', reason: 'update' })]);

    await messageStore.loadOlderEvents(ID);

    expect(messageStore.getMessages(ID).filter((m) => m.kind === 'cut_off').map((m) => (m as { dismissed?: true }).dismissed)).toEqual([undefined, true]);
  });

  it('gives a call in the older page the result and answer that came live', async () => {
    newerPage([ev({ type: 'user_message', text: 'and this', uuid: 's1', steer: true })], 200);
    messageStore.applyTurnState(ID, { midTurn: true, pendingPromptIds: ['r1'], agentLive: true }, false);
    messageStore.ingestEvent(ID, ev({ type: 'permission_resolved', requestId: 'r1', toolUseId: 't1', decision: 'allow' }));
    messageStore.ingestEvent(ID, ev({ type: 'tool_update', toolUseId: 't1', toolName: 'npm' }));
    messageStore.ingestEvent(ID, ev({ type: 'tool_update', toolUseId: 't1', toolName: 'npm test' }));
    messageStore.ingestEvent(ID, toolResult('t1', 'ok'));
    messageStore.ingestEvent(ID, result());
    olderPage([user('u1', 'go'), toolUse('t1'), ev({ type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: 't1', requestId: 'r1' })]);

    await messageStore.loadOlderEvents(ID);

    expect(toolCall('t1')).toMatchObject({ pending: false, toolName: 'npm test', result: 'ok' });
    expect(messageStore.getMessages(ID).find((m) => m.kind === 'permission')).toMatchObject({ resolved: true, decision: 'allow' });
  });

  it("keeps the thread's agent when the older page switches to one it had before", async () => {
    sessionStore.sessions = [{ id: ID, agentType: 'claude-code' }] as never;
    const changed = (from: string, to: string) => ev({ type: 'agent_changed', from, to, fromName: from, toName: to });
    newerPage([changed('gemini', 'claude-code'), user('u2', 'next'), result()], 200);
    olderPage([user('u1', 'go'), changed('claude-code', 'gemini')]);

    await messageStore.loadOlderEvents(ID);

    expect(sessionStore.sessions[0].agentType).toBe('claude-code');
  });

  it('drops a page that lands after the conversation was cleared', async () => {
    newerPage([user('u2', 'latest')], 200);
    let finish!: (v: unknown) => void;
    mockGroveBench.getEventHistoryPage.mockReturnValueOnce(new Promise((r) => { finish = r; }) as never);
    const loading = messageStore.loadOlderEvents(ID);
    messageStore.clearSession(ID);
    finish({ events: [user('u1', 'old')], totalCount: 999, startIndex: 0 });
    await loading;

    expect(messageStore.getMessages(ID)).toEqual([]);
  });
});

describe('rewind', () => {
  const ID = 'rewind-unloaded';
  const ev = (e: Record<string, unknown>) => e as unknown as AgentEvent;
  const user = (uuid: string, text: string) => ev({ type: 'user_message', text, uuid });

  afterEach(() => {
    messageStore.destroySession(ID);
    checkpointStore.checkpointsBySession = {};
  });

  it('to a message in a page not loaded yet, drops everything shown and loads the shorter history', async () => {
    messageStore.replayEvents(ID, [user('u5', 'fifth'), user('u6', 'sixth')], undefined, 200);
    messageStore.setPagination(ID, 202, 200);
    // The checkpoint's own text is a label: one line, cut short.
    checkpointStore.checkpointsBySession = { [ID]: [{ uuid: 'u2', turn: 2, ref: 'r2', text: '[a.txt, shot.png] second' }] };
    mockGroveBench.readAttachedFile.mockResolvedValueOnce('AAAA');
    // Main cut the history to the 150 events before u2.
    mockGroveBench.getEventHistoryPage
      .mockResolvedValueOnce({ events: [], totalCount: 150, startIndex: 149 } as never)
      .mockResolvedValueOnce({ events: [user('u1', 'first')], totalCount: 150, startIndex: 0 } as never);

    messageStore.ingestEvent(ID, ev({ type: 'rewind', toMessageId: 'u2', message: {
      text: '<file path="a.txt" length="2">\nhi\n</file>\n\nsecond\nprompt', images: [{ file: 'shot.png', name: 'shot.png' }],
    } }));

    await vi.waitFor(() => expect(messageStore.getMessages(ID).map((m) => (m as { text?: string }).text)).toEqual(['first']));
    await vi.waitFor(() => expect(messageStore.getDraft(ID)).toBe('second\nprompt'));
    expect(messageStore.getAttachments(ID)).toEqual([
      { name: 'a.txt', content: 'hi', type: 'text' },
      { name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA', type: 'image' },
    ]);
    expect(messageStore.hasOlderEvents(ID)).toBe(false);
  });

  it('conversation-only, while replaying history, keeps the edits of the turn it rewinds away', () => {
    messageStore.replayEvents(ID, [
      user('u1', 'edit it'),
      ev({ type: 'assistant_tool_use', toolName: 'Edit', toolInput: { file_path: 'a.ts', old_string: 'x', new_string: 'y' }, toolUseId: 't1', uuid: 'a1' }),
      ev({ type: 'tool_result', toolUseId: 't1', content: 'ok' }),
      ev({ type: 'result', subtype: 'success', isError: false }),
      user('u2', 'more'),
      ev({ type: 'rewind', toMessageId: 'u2', conversationOnly: true }),
    ]);

    expect(messageStore.preservedEditHistory[ID]?.map((f) => f.filePath)).toEqual(['a.ts']);
  });
});

describe('ingestEvent — tool views', () => {
  it('keeps the view an adapter attached to a tool call', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'run_shell_command', toolInput: {}, toolUseId: 't1', uuid: 'u1',
      toolView: { kind: 'shell', command: 'npm test' },
    });
    const msg = messageStore.getMessages(SID).find((m) => m.kind === 'tool_call');
    expect(msg && msg.kind === 'tool_call' && msg.toolView).toEqual({ kind: 'shell', command: 'npm test' });
  });

  it('fills in a tool call and its permission prompt from tool_update', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'edit', toolInput: {}, toolUseId: 't2', uuid: 'u2',
      toolView: { kind: 'edit', summary: 'Editing' },
    });
    messageStore.ingestEvent(SID, {
      type: 'permission_request', toolName: 'edit', toolInput: {}, toolUseId: 't2', requestId: 'r2', toolCategory: 'edit',
      toolView: { kind: 'edit', summary: 'Editing' },
    });
    const view = { kind: 'edit' as const, path: 'a.ts', edits: [{ oldText: 'a', newText: 'b' }] };
    messageStore.ingestEvent(SID, { type: 'tool_update', toolUseId: 't2', toolName: 'replace', toolView: view });
    const msgs = messageStore.getMessages(SID);
    const call = msgs.find((m) => m.kind === 'tool_call');
    const perm = msgs.find((m) => m.kind === 'permission');
    expect(call && call.kind === 'tool_call' && [call.toolName, call.toolView]).toEqual(['replace', view]);
    expect(perm && perm.kind === 'permission' && perm.toolView).toEqual(view);
  });

  it('refreshes the running activity when tool_update fills in its call', () => {
    // ACP agents report a call by its kind first, then its command.
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'execute', toolInput: {}, toolUseId: 't4', uuid: 'u4',
      toolView: { kind: 'shell', summary: 'Running a command' },
    });
    messageStore.ingestEvent(SID, {
      type: 'tool_update', toolUseId: 't4', toolName: 'run_shell_command', toolInput: { command: 'npm test' },
      toolView: { kind: 'shell', command: 'npm test' },
    });

    expect(messageStore.getActivity(SID)).toMatchObject({
      activity: 'tool_starting', toolName: 'run_shell_command', toolSummary: 'npm test', toolUseId: 't4',
    });
  });

  it('leaves the activity alone when tool_update is for another call', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'execute', toolInput: {}, toolUseId: 't5', uuid: 'u5',
      toolView: { kind: 'shell', command: 'npm run build' },
    });
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'read', toolInput: {}, toolUseId: 't6', uuid: 'u6',
      toolView: { kind: 'read', path: 'a.ts' },
    });
    messageStore.ingestEvent(SID, {
      type: 'tool_update', toolUseId: 't5', toolView: { kind: 'shell', command: 'npm run build -- --watch' },
    });

    expect(messageStore.getActivity(SID)).toMatchObject({ toolName: 'read', toolUseId: 't6' });
  });

  it('keeps the same activity object when tool_update changes nothing it shows', () => {
    // ACP sends an update for each chunk of a command's output.
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'execute', toolInput: {}, toolUseId: 't7', uuid: 'u7',
      toolView: { kind: 'shell', command: 'npm test' },
    });
    const before = messageStore.getActivity(SID);
    messageStore.ingestEvent(SID, { type: 'tool_update', toolUseId: 't7', toolView: { kind: 'shell', command: 'npm test' } });

    expect(messageStore.getActivity(SID)).toBe(before);
  });

  it('lists edits from adapter views in the turn\'s file changes', () => {
    messageStore.ingestEvent(SID, { type: 'user_message', text: 'go' });
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'edit', toolInput: {}, toolUseId: 't3', uuid: 'u3',
      toolView: { kind: 'edit', path: '/w/a.ts', edits: [{ oldText: 'a', newText: 'b' }] },
    });
    messageStore.ingestEvent(SID, { type: 'tool_result', toolUseId: 't3', content: 'ok' });
    messageStore.ingestEvent(SID, { type: 'result', subtype: 'success', isError: false });
    expect(messageStore.getLastTurnFileChanges(SID).map((c) => c.filePath)).toEqual(['/w/a.ts']);
  });
});

describe('ingestEvent — tool_progress summary', () => {
  it('shows the summary of the call the progress is for, not the last one started', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'p1', uuid: 'u1',
    });
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'Grep', toolInput: { pattern: 'foo' }, toolUseId: 'p2', uuid: 'u2',
    });

    messageStore.ingestEvent(SID, { type: 'tool_progress', toolName: 'Bash', toolUseId: 'p1', elapsedSeconds: 3 });

    expect(messageStore.getActivity(SID)).toMatchObject({ toolName: 'Bash', toolSummary: 'npm test', toolUseId: 'p1' });
    expect(messageStore.getToolSeconds(SID, 'p1')).toBe(3);
  });

  it('keeps the summary across progress for the same call', () => {
    messageStore.ingestEvent(SID, {
      type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm run build' }, toolUseId: 'p3', uuid: 'u3',
    });
    messageStore.ingestEvent(SID, { type: 'tool_progress', toolName: 'Bash', toolUseId: 'p3', elapsedSeconds: 1 });
    messageStore.ingestEvent(SID, { type: 'tool_progress', toolName: 'Bash', toolUseId: 'p3', elapsedSeconds: 2 });

    expect(messageStore.getActivity(SID)).toMatchObject({ toolSummary: 'npm run build' });
    expect(messageStore.getToolSeconds(SID, 'p3')).toBe(2);
  });
});

describe('turns cut off when Grove Bench stopped', () => {
  const prompt: AgentEvent = { type: 'user_message', text: 'Run the tests', uuid: 'p1' };
  const cutOff: AgentEvent = { type: 'turn_cut_off', reason: 'update', at: 1_000 };
  const sent = () => mockGroveBench.sendMessage.mock.calls.map((c: unknown[]) => [c[1], c[4]]);

  /** The thread as it comes back: its history replayed, the agent up. */
  function reopened(...events: AgentEvent[]) {
    messageStore.replayEvents(SID, [prompt, cutOff, { type: 'process_exit' }, ...events]);
    messageStore.setIsReady(SID, true);
  }

  it('shows the cut-off turn, open until a prompt or a dismissal answers it', () => {
    reopened();
    expect(messageStore.openCutOff(SID)).toMatchObject({ kind: 'cut_off', reason: 'update', at: 1_000 });
    expect(messageStore.getIsRunning(SID)).toBe(false);

    messageStore.replayEvents(SID, [prompt, cutOff, { type: 'process_exit' }, { type: 'user_message', text: 'carry on', continued: true }]);
    expect(messageStore.openCutOff(SID)).toBeNull();
    expect(messageStore.getMessages(SID).at(-1)).toMatchObject({ kind: 'user', continued: true });

    reopened({ type: 'turn_cut_off_dismissed' });
    expect(messageStore.openCutOff(SID)).toBeNull();
  });

  it('Continue sends its prompt first, marked, and the queue after it', async () => {
    reopened();
    messageStore.queuedBySession = { [SID]: [{ id: 'q1', displayText: 'Then the changelog', outgoing: 'Then the changelog' }] };
    messageStore.queuePausedBySession = { [SID]: true };

    messageStore.continueCutOff(SID);

    expect(sent()).toEqual([[CONTINUE_PROMPT, { ...SENT, continued: true }]]);
    expect(messageStore.openCutOff(SID)).toBeNull();
    expect(messageStore.getMessages(SID).at(-1)).toMatchObject({ kind: 'user', continued: true });
    expect(messageStore.isQueuePaused(SID)).toBe(false);
    expect(messageStore.getQueue(SID).map((m) => m.id)).toEqual(['q1']);
  });

  it("Continue on a thread whose history isn't loaded yet (Continue all) goes once it is, after it", async () => {
    messageStore.continueCutOff(SID);
    messageStore.continueCutOff(SID);
    expect(sent()).toEqual([]);
    expect(messageStore.getQueue(SID).filter((m) => m.continued)).toHaveLength(1);
    expect(messageStore.hasQueuedContinue(SID)).toBe(true);

    // The thread's pane loads its history as its agent starts again.
    messageStore.replayEvents(SID, [prompt, cutOff, { type: 'process_exit' }]);
    await Promise.resolve();
    expect(sent()).toEqual([[CONTINUE_PROMPT, { ...SENT, continued: true }]]);
    expect(messageStore.getMessages(SID).map((m) => m.kind)).toEqual(['user', 'cut_off', 'user']);
    expect(messageStore.openCutOff(SID)).toBeNull();
  });

  it('Dismiss tells main, and the notice goes at once', () => {
    reopened();
    messageStore.dismissCutOff(SID);
    expect(messageStore.openCutOff(SID)).toBeNull();
    expect(mockGroveBench.dismissCutOff).toHaveBeenCalledWith(SID);
  });

  it('a Continue held in a paused queue (restored, or after Stop) still waits on the user', () => {
    sessionStore.sessions = [{ id: SID, branch: 'b', repoPath: '/repo', status: 'running' }] as never;
    messageStore.replayEvents(SID, [prompt, cutOff, { type: 'process_exit' }]);
    messageStore.queuedBySession = { [SID]: [{ id: 'c1', displayText: CONTINUE_PROMPT, outgoing: CONTINUE_PROMPT, continued: true }] };
    messageStore.queuePausedBySession = { [SID]: true };
    expect(messageStore.isContinuePending(SID)).toBe(false);

    messageStore.queuePausedBySession = {};
    expect(messageStore.isContinuePending(SID)).toBe(true);
    // Its agent isn't up and isn't starting.
    sessionStore.sessions = [{ id: SID, branch: 'b', repoPath: '/repo', status: 'stopped' }] as never;
    expect(messageStore.isContinuePending(SID)).toBe(false);

    // Dismiss drops it.
    messageStore.dismissCutOff(SID);
    expect(messageStore.hasQueuedContinue(SID)).toBe(false);
  });
});
