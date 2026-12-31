import { describe, it, expect } from 'vitest';
import { sessionSubtitle, pendingAsk, pendingPermissionTool, lastTextSnippet, firstPromptSnippet } from './session-subtitle.js';
import type { ChatMessage } from '../stores/messages.svelte.js';

const IDLE = { activity: 'idle' as const };

describe('sessionSubtitle', () => {
  it('prioritizes a pending permission over everything else', () => {
    const s = sessionSubtitle({
      isRunning: true,
      activity: { activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm test' },
      pendingTool: 'Bash',
      lastText: 'previous answer',
      firstPrompt: 'do things',
    });
    expect(s).toEqual({ text: 'Wants to run a command', tone: 'waiting' });
  });

  it('says a turn was cut off, below a pending prompt and not while it runs again', () => {
    const base = { activity: IDLE, pendingTool: null, lastText: 'previous answer', firstPrompt: null, cutOff: true };
    expect(sessionSubtitle({ ...base, isRunning: false })).toEqual({ text: 'Cut off when Grove Bench closed', tone: 'waiting' });
    expect(sessionSubtitle({ ...base, isRunning: true })?.tone).toBe('working');
    expect(sessionSubtitle({ ...base, isRunning: false, pendingTool: 'question' })?.text).toBe('Waiting for your answer');
  });

  it("says why an agent couldn't start over a turn cut off before that, unless the thread is at work again", () => {
    const base = { activity: IDLE, pendingTool: null, lastText: null, firstPrompt: null, cutOff: true, startError: 'spawn failed' };
    expect(sessionSubtitle({ ...base, isRunning: false })).toEqual({ text: 'spawn failed', tone: 'failed' });
    expect(sessionSubtitle({ ...base, isRunning: true })).toEqual({ text: 'Working…', tone: 'working' });
  });

  it("says a new thread's first message hasn't been sent, unless it is at work", () => {
    const base = { activity: IDLE, pendingTool: null, lastText: null, firstPrompt: null, firstUnsent: true };
    expect(sessionSubtitle({ ...base, isRunning: false })).toEqual({ text: "Your first message hasn't been sent", tone: 'waiting' });
    expect(sessionSubtitle({ ...base, isRunning: true })?.tone).toBe('working');
  });

  it('says a turn failed, unless the thread is at work again', () => {
    const base = { activity: IDLE, pendingTool: null, lastText: 'Running the suite.', firstPrompt: null, failed: true };
    expect(sessionSubtitle({ ...base, isRunning: false })).toEqual({ text: 'Ended with an error', tone: 'failed' });
    expect(sessionSubtitle({ ...base, isRunning: true })?.tone).toBe('working');
    expect(sessionSubtitle({ ...base, isRunning: false, backgroundAgents: ['Review'] })?.tone).toBe('working');
  });

  it('phrases a pending question as waiting for an answer', () => {
    const s = sessionSubtitle({ isRunning: true, activity: IDLE, pendingTool: 'question', lastText: null, firstPrompt: null });
    expect(s).toEqual({ text: 'Waiting for your answer', tone: 'waiting' });
  });

  it('says what it asks: the question, or what the tool would touch', () => {
    const base = { isRunning: true, activity: IDLE, lastText: null, firstPrompt: null };
    const text = (messages: unknown[], pendingTool: string) =>
      sessionSubtitle({ ...base, pendingTool, pendingAsk: pendingAsk(messages as never) })?.text;
    expect(text([{ kind: 'question', questions: [{ question: 'Keep the **old** route?' }], resolved: false }], 'question')).toBe('Keep the old route?');
    expect(text([{ kind: 'elicitation', request: { message: 'Which account?' }, resolved: false }], 'question')).toBe('Which account?');
    expect(text([{ kind: 'permission', toolName: 'Bash', toolInput: { command: 'npm test' }, resolved: false }], 'Bash')).toBe('Wants to run a command: npm test');
    // Answered already: nothing to quote.
    expect(text([{ kind: 'question', questions: [{ question: 'Old?' }], resolved: true }], 'question')).toBe('Waiting for your answer');
    expect(text([{ kind: 'limit', resolved: false }], 'limit')).toBe('Paused at a limit');
  });

  it('shows the running tool with its summary while working', () => {
    const s = sessionSubtitle({
      isRunning: true,
      activity: { activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm run build' },
      pendingTool: null,
      lastText: null,
      firstPrompt: null,
    });
    expect(s).toEqual({ text: 'Bash: npm run build', tone: 'working' });
  });

  it('names the plan and MCP tools in plain words', () => {
    const plan = sessionSubtitle({ isRunning: true, activity: IDLE, pendingTool: 'ExitPlanMode', lastText: null, firstPrompt: null });
    expect(plan).toEqual({ text: 'Has a plan for you to approve', tone: 'waiting' });
    const mcp = sessionSubtitle({
      isRunning: true,
      activity: { activity: 'tool_starting', toolName: 'mcp__linear__create_issue' },
      pendingTool: null, lastText: null, firstPrompt: null,
    });
    expect(mcp).toEqual({ text: 'Running create issue (linear)…', tone: 'working' });
  });

  it('shows a generic running label without a tool summary', () => {
    const s = sessionSubtitle({
      isRunning: true,
      activity: { activity: 'tool_starting', toolName: 'Read' },
      pendingTool: null, lastText: null, firstPrompt: null,
    });
    expect(s).toEqual({ text: 'Running Read…', tone: 'working' });
  });

  it('shows thinking / generic working states', () => {
    expect(sessionSubtitle({ isRunning: true, activity: { activity: 'thinking' }, pendingTool: null, lastText: null, firstPrompt: null }))
      .toEqual({ text: 'Thinking…', tone: 'working' });
    expect(sessionSubtitle({ isRunning: true, activity: { activity: 'generating' }, pendingTool: null, lastText: null, firstPrompt: null }))
      .toEqual({ text: 'Working…', tone: 'working' });
  });

  it('shows background agents still running after the turn', () => {
    const idle = { isRunning: false, activity: IDLE, pendingTool: null, lastText: 'the answer', firstPrompt: 'the ask' };
    expect(sessionSubtitle({ ...idle, backgroundAgents: ['Explore auth flow'] }))
      .toEqual({ text: 'Background agent: Explore auth flow', tone: 'working' });
    expect(sessionSubtitle({ ...idle, backgroundAgents: [''] }))
      .toEqual({ text: 'Background agent running…', tone: 'working' });
    expect(sessionSubtitle({ ...idle, backgroundAgents: ['a', 'b'] }))
      .toEqual({ text: '2 background agents running…', tone: 'working' });
    // The live turn and a pending answer come first.
    expect(sessionSubtitle({ ...idle, isRunning: true, activity: { activity: 'thinking' }, backgroundAgents: ['a'] }))
      .toEqual({ text: 'Thinking…', tone: 'working' });
    expect(sessionSubtitle({ ...idle, pendingTool: 'question', backgroundAgents: ['a'] }))
      .toEqual({ text: 'Waiting for your answer', tone: 'waiting' });
  });

  it('falls back to last text, then first prompt, when idle', () => {
    expect(sessionSubtitle({ isRunning: false, activity: IDLE, pendingTool: null, lastText: 'the answer', firstPrompt: 'the ask' }))
      .toEqual({ text: 'the answer', tone: 'context' });
    expect(sessionSubtitle({ isRunning: false, activity: IDLE, pendingTool: null, lastText: null, firstPrompt: 'the ask' }))
      .toEqual({ text: 'the ask', tone: 'context' });
  });

  it('returns null when there is nothing to show', () => {
    expect(sessionSubtitle({ isRunning: false, activity: IDLE, pendingTool: null, lastText: null, firstPrompt: null })).toBeNull();
  });

  it('collapses whitespace and truncates long text', () => {
    const s = sessionSubtitle({
      isRunning: false, activity: IDLE, pendingTool: null,
      lastText: `line one\n\n   ${'x'.repeat(200)}`, firstPrompt: null,
    });
    expect(s!.text.startsWith('line one x')).toBe(true);
    expect(s!.text.endsWith('…')).toBe(true);
    expect(s!.text.length).toBeLessThanOrEqual(91);
  });
});

describe('message helpers', () => {
  const messages: ChatMessage[] = [
    { kind: 'user', id: 'u0', text: '/clear' },
    { kind: 'user', id: 'u1', text: 'fix the sidebar' },
    { kind: 'text', id: 'a1', text: 'On it', uuid: '' },
    { kind: 'permission', id: 'p1', requestId: 'r1', toolName: 'Bash', toolInput: {}, toolUseId: 't1', resolved: true },
    { kind: 'text', id: 'a2', text: 'Done — sidebar fixed', uuid: '' },
  ];

  it('firstPromptSnippet skips slash commands', () => {
    expect(firstPromptSnippet(messages)).toBe('fix the sidebar');
    expect(firstPromptSnippet([{ kind: 'user', id: 'u', text: '/api/users returns 500' }, ...messages])).toBe('/api/users returns 500');
  });

  it('lastTextSnippet returns the most recent text', () => {
    expect(lastTextSnippet(messages)).toBe('Done — sidebar fixed');
  });

  it('lastTextSnippet drops markdown syntax', () => {
    const md: ChatMessage[] = [{ kind: 'text', id: 'm1', text: '## Investigation summary\n\nThe **flakiness** came from `retry-helper.ts`', uuid: '' }];
    expect(lastTextSnippet(md)).toBe('Investigation summary The flakiness came from retry-helper.ts');
  });

  it('skips a message that is only markdown syntax', () => {
    const md: ChatMessage[] = [
      { kind: 'user', id: 'u1', text: '***' },
      { kind: 'user', id: 'u2', text: 'the real prompt' },
      { kind: 'text', id: 'm1', text: 'the real answer', uuid: '' },
      { kind: 'text', id: 'm2', text: '---', uuid: '' },
    ];
    expect(lastTextSnippet(md)).toBe('the real answer');
    expect(firstPromptSnippet(md)).toBe('the real prompt');
  });

  it('firstPromptSnippet drops markdown syntax', () => {
    const md: ChatMessage[] = [{ kind: 'user', id: 'u1', text: '# Task\n1. fix [the bug](https://x.test)' }];
    expect(firstPromptSnippet(md)).toBe('Task fix the bug');
  });

  it('pendingPermissionTool ignores resolved permissions', () => {
    expect(pendingPermissionTool(messages)).toBeNull();
  });

  it('pendingPermissionTool finds the latest unresolved permission', () => {
    const withPending: ChatMessage[] = [
      ...messages,
      { kind: 'permission', id: 'p2', requestId: 'r2', toolName: 'Write', toolInput: {}, toolUseId: 't2', resolved: false },
    ];
    expect(pendingPermissionTool(withPending)).toBe('Write');
  });

  it('pendingPermissionTool reports unresolved questions', () => {
    const withQuestion: ChatMessage[] = [
      ...messages,
      { kind: 'question', id: 'q1', requestId: 'r3', toolUseId: 't3', questions: [], resolved: false },
    ];
    expect(pendingPermissionTool(withQuestion)).toBe('question');
  });
});
