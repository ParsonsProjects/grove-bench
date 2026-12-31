import type { ChatMessage } from '../stores/messages.svelte.js';
import { userMessageLabel } from './message-label.js';
import { approvalRequest, toolLabel } from './tool-names.js';
import { oneLine, plainSnippet } from '../../shared/plain-text.js';
import { isSlashCommand } from '../../shared/slash-command.js';
import { toolViewOf, toolViewSummary, type ToolView } from '../../shared/tool-view.js';

/** Visual tone of the subtitle line — drives its color in the sidebar. */
export type SubtitleTone = 'working' | 'waiting' | 'failed' | 'context';

export interface SessionSubtitle {
  text: string;
  tone: SubtitleTone;
}

const MAX_LEN = 90;

/** A chat message as one line of plain text: markdown syntax dropped. Null
 *  when nothing is left (a message that is only syntax), so the search goes on. */
function snippet(text: string, maxLen = MAX_LEN): string | null {
  return plainSnippet(text, maxLen) || null;
}

/** The tool name of the most recent unresolved permission request, if any:
 *  'question' for a question or MCP elicitation, 'limit' for a thread
 *  paused at a limit. */
export function pendingPermissionTool(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind === 'permission' && !m.resolved) return m.toolName;
    if ((m.kind === 'question' || m.kind === 'elicitation') && !m.resolved) return 'question';
    if (m.kind === 'limit' && !m.resolved) return 'limit';
  }
  return null;
}

/** The view the adapter gave the tool awaiting approval (see
 *  shared/tool-view.ts), when it gave one. */
export function pendingPermissionView(messages: ChatMessage[]): ToolView | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind === 'permission' && !m.resolved) return m.toolView;
    if ((m.kind === 'question' || m.kind === 'elicitation' || m.kind === 'limit') && !m.resolved) return undefined;
  }
  return undefined;
}

/** Most recent user/assistant text in the loaded messages (slash commands skipped). */
export function lastTextSnippet(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    // A user message reads as the chat shows it: attachment names, then the text.
    const text =
      m.kind === 'text' ? snippet(m.text)
      : m.kind === 'user' && !isSlashCommand(m.text) ? snippet(userMessageLabel(m))
      : null;
    if (text) return text;
  }
  return null;
}

/** Why the agent couldn't start: the last error since the last turn or
 *  prompt. Null when the messages don't say. */
export function startErrorText(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind === 'error') return m.text.trim() || null;
    if (m.kind === 'result' || m.kind === 'user') return null;
  }
  return null;
}

/** First real user prompt in the loaded messages (slash commands skipped).
 *  `maxLen` defaults to the sidebar row's length. */
export function firstPromptSnippet(messages: ChatMessage[], maxLen = MAX_LEN): string | null {
  for (const m of messages) {
    const text = m.kind === 'user' && !isSlashCommand(m.text) ? snippet(userMessageLabel(m), maxLen) : null;
    if (text) return text;
  }
  return null;
}

/** What the thread is asking you, in its own words: the question, or the
 *  command, file or page a tool wants. Null when it says nothing more. */
export function pendingAsk(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind === 'permission' && !m.resolved) {
      const view = toolViewOf(m);
      return view.kind === 'plan' ? null : toolViewSummary(view) || null;
    }
    if (m.kind === 'question' && !m.resolved) return m.questions[0]?.question || null;
    if (m.kind === 'elicitation' && !m.resolved) return m.request.message || null;
    if (m.kind === 'limit' && !m.resolved) return null;
  }
  return null;
}

export interface SubtitleInput {
  /** Whether the agent is currently processing a turn. */
  isRunning: boolean;
  /** What the background agents still running after the turn are doing
   *  (their task descriptions), from backgroundTaskStore.runningAgents(). */
  backgroundAgents?: string[];
  /** Current activity, from messageStore.getActivity(). */
  activity: { activity: 'thinking' | 'tool_starting' | 'generating' | 'idle'; toolName?: string; toolSummary?: string };
  /** Tool awaiting user approval (null when none). */
  pendingTool: string | null;
  /** The adapter's view of that tool, when it gave one. */
  pendingToolView?: ToolView;
  /** What it asks, in its own words (pendingAsk). */
  pendingAsk?: string | null;
  /** Most recent conversation text (loaded messages or main-process preview). */
  lastText: string | null;
  /** First user prompt (loaded messages or main-process preview). */
  firstPrompt: string | null;
  /** Its last turn was cut off when Grove Bench stopped, and waits for
   *  Continue or Dismiss (shared/cut-off.ts). */
  cutOff?: boolean;
  /** Its first message waits to be sent (firstMessageUnsent). */
  firstUnsent?: boolean;
  /** Its last turn ended with an error (threadFailed). */
  failed?: boolean;
  /** Its agent couldn't start: why, or '' when nothing says (startErrorText). */
  startError?: string | null;
}

/**
 * One-line context subtitle for a sidebar session row, most urgent first:
 * waiting-for-approval > an agent that couldn't start > a cut-off turn >
 * an unsent first message > live activity > background agents > a failed turn > last message > first prompt.
 * Returns null when there is nothing meaningful to show.
 */
export function sessionSubtitle(input: SubtitleInput): SessionSubtitle | null {
  if (input.pendingTool) {
    return {
      text: input.pendingTool === 'question' ? (input.pendingAsk && snippet(input.pendingAsk)) || 'Waiting for your answer'
        : input.pendingTool === 'limit' ? 'Paused at a limit'
          : oneLine(capitalise(approvalRequest(input.pendingTool, input.pendingToolView)) + (input.pendingAsk ? `: ${input.pendingAsk}` : ''), MAX_LEN),
      tone: 'waiting',
    };
  }

  if (input.startError != null && !input.isRunning) {
    return { text: input.startError ? oneLine(input.startError, MAX_LEN) : "The agent couldn't start", tone: 'failed' };
  }

  if (input.cutOff && !input.isRunning) return { text: 'Cut off when Grove Bench closed', tone: 'waiting' };
  if (input.firstUnsent && !input.isRunning) return { text: "Your first message hasn't been sent", tone: 'waiting' };

  if (input.isRunning) {
    const { activity, toolName, toolSummary } = input.activity;
    if (activity === 'tool_starting' && toolName) {
      const name = toolLabel(toolName);
      return { text: oneLine(toolSummary ? `${name}: ${toolSummary}` : `Running ${name}…`, MAX_LEN), tone: 'working' };
    }
    if (activity === 'thinking') return { text: 'Thinking…', tone: 'working' };
    return { text: 'Working…', tone: 'working' };
  }

  const agents = input.backgroundAgents ?? [];
  if (agents.length > 1) return { text: `${agents.length} background agents running…`, tone: 'working' };
  if (agents.length === 1) {
    return { text: agents[0] ? oneLine(`Background agent: ${agents[0]}`, MAX_LEN) : 'Background agent running…', tone: 'working' };
  }

  if (input.failed) return { text: 'Ended with an error', tone: 'failed' };

  const context = input.lastText || input.firstPrompt;
  return context ? { text: oneLine(context, MAX_LEN), tone: 'context' } : null;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
