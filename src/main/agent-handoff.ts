/**
 * Switching a conversation to another agent. The new agent starts a session
 * of its own, so it knows nothing of the conversation; when the user agreed
 * to it, the first message it gets carries a transcript built from Grove's
 * own event log: the user's messages, the agents' replies and the files
 * changed. No tool output, no thinking. An agent that comes back carries on
 * in the session it had (agent-conversation.ts), so it gets only what was
 * said since. What doesn't fit it can read with thread_read (grove-thread).
 *
 * This sends a conversation's content from one provider to another, so it
 * only happens when the user picked it in the switch dialog, which says so.
 * The only other place is a thread the user attaches (thread-reference.ts).
 * Background tasks read only what came after the last switch
 * (eventsSinceAgentChange), but for the branch's name, which is made from the
 * first message the agent may see (eventsAgentMaySee).
 */
import path from 'node:path';
import type { AgentEvent } from '../shared/types.js';
import { subagentParent } from '../shared/types.js';
import { changesFiles, toolViewOf } from '../shared/tool-view.js';
import { cutSentBlocks, cutWhole, userEventText } from '../shared/prompt-text.js';
import { ownEventIndexes, withoutSession } from './agent-conversation.js';
import { toolCalls } from './tool-calls.js';

/** The longest transcript for a model whose context size isn't known, in
 *  characters (roughly 8k tokens). */
export const HANDOFF_DEFAULT_CHARS = 32_000;
/** And for any model (roughly 30k tokens): the agent rereads it every turn. */
export const HANDOFF_MAX_CHARS = 120_000;
/** The share of a model's context a transcript may take. */
const CONTEXT_SHARE = 0.1;
const CHARS_PER_TOKEN = 4;

/** The longest transcript to send a model with this context size (tokens). */
export function handoffChars(contextWindow: number | undefined): number {
  if (!contextWindow) return HANDOFF_DEFAULT_CHARS;
  return Math.min(Math.round(contextWindow * CONTEXT_SHARE * CHARS_PER_TOKEN), HANDOFF_MAX_CHARS);
}

type AgentChanged = Extract<AgentEvent, { type: 'agent_changed' }>;

/**
 * The part of a conversation the agent it runs on now took part in: the
 * events after the last switch. Background tasks (memory notes, the goal,
 * skill suggestions) run on the conversation's agent, so they read only
 * this, and nothing from before a switch reaches the new provider except
 * the transcript the user agreed to.
 */
export function eventsSinceAgentChange<T extends { type: string }>(events: readonly T[]): T[] {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === 'agent_changed') return events.slice(i + 1);
  }
  return [...events];
}

/**
 * The part of a thread the agent it runs on now may see: all of it, until the
 * user switched agents. Then what was said since, with the transcript they
 * agreed to send, or for an agent that came back without one, what it could
 * see when it left.
 */
export function eventsAgentMaySee(history: readonly AgentEvent[]): AgentEvent[] {
  const index = history.findLastIndex((e) => e.type === 'agent_changed');
  if (index === -1) return [...history];
  const { to, transcript, returned } = history[index] as AgentChanged;
  if (transcript) return history.slice(agreedFrom(history, index));
  const left = returned ? history.slice(0, index).findLastIndex((e) => e.type === 'agent_changed' && e.from === to) : -1;
  return [...(left === -1 ? [] : eventsAgentMaySee(history.slice(0, left))), ...history.slice(index + 1)];
}

/** What a /clear leaves of `history`: nothing, but for a mark that the thread
 *  has a part its agent may not see. Its title and goal can still sum it up. */
export function clearedHistory(history: readonly AgentEvent[]): AgentEvent[] {
  const last = lastAgentChange(history);
  return last && eventsAgentMaySee(history).length < history.length ? [{ ...withoutSession(last), transcript: false }] : [];
}

/** The last switch in `events`, or null. */
export function lastAgentChange(events: readonly AgentEvent[]): AgentChanged | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === 'agent_changed') return e;
  }
  return null;
}

/** A message the agent reads as a command, which must lead the text.
 *  `commands`: the ones it has, by name. Without them (an agent reports them
 *  as it starts) anything that looks like one is, but not a path. Grove Bench
 *  sees to /clear itself, whatever the agent has. */
export function isSlashCommand(text: string, commands: readonly string[] = []): boolean {
  const name = /^\s*\/([A-Za-z]\S*)/.exec(text)?.[1];
  if (!name) return false;
  return name === 'clear' || (commands.length > 0 ? commands.includes(name) : !name.includes('/'));
}

/** Events that show the new agent got a message and answered it. */
const REPLIES: ReadonlySet<AgentEvent['type']> = new Set(['assistant_text', 'assistant_tool_use', 'thinking']);

/** The switch whose transcript the agent is still due: the last agent_changed,
 *  when it asked for one, until a turn shows that the agent got it and kept it
 *  (`tookTranscript`), whatever was sent or lost meanwhile. Not once it has
 *  turned it down too often. */
export function pendingHandoff(history: readonly AgentEvent[]): { index: number; event: AgentChanged } | null {
  const index = history.findLastIndex((e) => e.type === 'agent_changed');
  const event = history[index] as AgentChanged | undefined;
  if (!event?.transcript || gaveUpTranscript(history)) return null;
  if (!event.tracked) return unansweredSwitch(history);
  return neverTook(history, index) ? { index, event } : null;
}

/** How often an agent may turn down the message with the transcript. More
 *  tries would keep it from hearing anything the user says. */
const TRANSCRIPT_TRIES = 2;

/** Whether the agent has turned down the transcript it was due as often as it
 *  may since the last switch. It is due again after the next one. */
export function gaveUpTranscript(history: readonly AgentEvent[]): boolean {
  const index = history.findLastIndex((e) => e.type === 'agent_changed');
  return index !== -1 && history.slice(index).filter((e) => e.type === 'result' && e.refusedTranscript).length >= TRANSCRIPT_TRIES;
}

/** Whether the agent the switch at `index` brought was to get the transcript,
 *  and no turn it had until the next switch shows that it did. */
function neverTook(history: readonly AgentEvent[], index: number): boolean {
  const { transcript, tracked } = history[index] as AgentChanged;
  if (!transcript || !tracked) return false;
  for (const e of history.slice(index + 1)) {
    if (e.type === 'agent_changed') break;
    if (e.type === 'result' && e.tookTranscript) return false;
  }
  return true;
}

/** Whether the agent has begun to answer the latest message, in a turn that
 *  hasn't ended in `history` yet. */
export function answering(history: readonly AgentEvent[]): boolean {
  const i = history.findLastIndex((e) => REPLIES.has(e.type) && !subagentParent(e));
  return i !== -1 && !history.slice(i).some((e) => e.type === 'result' || (e.type === 'user_message' && !e.steer));
}

/** Whether Grove's instructions are due, for an agent that only gets them
 *  with a message (AdapterConfig.repeatInstructions): no turn since the
 *  thread came to it, or its conversation began, shows that it kept a message
 *  that carried them. One back in its own session is told them again, as they
 *  may have changed. */
export function instructionsDue(history: readonly AgentEvent[]): boolean {
  let kept = false;
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    if (e.type === 'agent_changed' || (e.type === 'status' && e.newConversation)) return true;
    if (e.type === 'result') kept = !e.promptDropped;
    // The agent went: a message before this with no result was cut off.
    else if (e.type === 'process_exit') kept = false;
    else if (e.type === 'user_message' && kept && !isSlashCommand(e.text)) return false;
  }
  return true;
}

function unansweredSwitch(history: readonly AgentEvent[]): { index: number; event: AgentChanged } | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    if (REPLIES.has(e.type) && !subagentParent(e)) return null;
    if (e.type === 'agent_changed') return { index: i, event: e };
  }
  return null;
}

/** What was said in a thread, one message each: the user's, or an agent's
 *  whole reply to it. */
interface ThreadMessage {
  /** Its place in the thread, from 1: the number the agent asks for it by. */
  n: number;
  who: string;
  text: string;
  /** Where it starts in the events. */
  index: number;
}

type UserMessage = Extract<AgentEvent, { type: 'user_message' }>;

/** A user's message whole. Attachments sent with nothing typed read by name,
 *  not as an empty line. */
const wholeText = (e: UserMessage): string => (e.text.trim() ? e.text : userEventText(e));

/** The messages of `events`. `fromName` is the agent the thread began with. */
export function threadMessages(events: readonly AgentEvent[], fromName: string, userText = wholeText): ThreadMessage[] {
  const messages: ThreadMessage[] = [];
  let speaker = fromName;
  let reply: { text: string; index: number } | null = null;
  const add = (who: string, text: string, index: number) => {
    if (text.trim()) messages.push({ n: messages.length + 1, who, text: text.trim(), index });
  };
  const flush = () => {
    if (reply) add(speaker, reply.text, reply.index);
    reply = null;
  };
  events.forEach((e, index) => {
    if (e.type === 'agent_changed') {
      flush();
      speaker = e.toName;
    } else if (e.type === 'user_message') {
      flush();
      add('User', userText(e), index);
    } else if (e.type === 'assistant_text' && !subagentParent(e)) {
      reply = { text: reply ? `${reply.text}\n${e.text}` : e.text, index: reply?.index ?? index };
    }
  });
  flush();
  return messages;
}

/** Who had the thread first: the agent before its first switch, or `now`,
 *  the one it has, when it never switched. */
export function firstAgentName(history: readonly AgentEvent[], now = 'Agent'): string {
  return history.find((e) => e.type === 'agent_changed')?.fromName ?? now;
}

/** The files the agents' tools changed, as their calls name them. */
export function changedPaths(events: readonly AgentEvent[]): string[] {
  const files = new Set<string>();
  for (const call of toolCalls(events).values()) {
    const view = toolViewOf(call);
    if (!changesFiles(view, call.toolCategory)) continue;
    for (const p of [view.path, ...(view.morePaths ?? [])]) if (p) files.add(p);
  }
  return [...files];
}

const line = (m: ThreadMessage, text = m.text) => `[${m.n}] ${m.who}: ${text}`;

/** The text of `m`, cut to about `max` characters when it's longer: the files
 *  attached to it first, as what the user typed says what to do with them. */
function cutTo(m: ThreadMessage, max: number): string {
  if (m.text.length <= max) return m.text;
  const how = `thread_read with from: ${m.n} gives all of it`;
  const { blocks, typed } = cutSentBlocks(m.text, max, how);
  return blocks + (typed.length > max ? `${cutWhole(typed, max)} [cut here: ${how}]` : typed);
}

/** Where in `history` the agent the switch at `index` brought back stopped
 *  knowing what was said: the first message after its last reply, which it may
 *  never have had (stopped or failed before it was sent), or else the switch
 *  away. A reply in a turn whose prompt it may have forgotten doesn't count,
 *  and when it never got the transcript it was due the time before, it knows
 *  no more than it did then. 0 when it starts afresh, or its session turned
 *  out to be gone. */
function knownUpTo(history: readonly AgentEvent[], index: number): number {
  const { to, returned } = history[index] as AgentChanged;
  if (!returned || history.slice(index).some((e) => e.type === 'status' && e.newConversation)) return 0;
  const reply = lastKeptReply(history, index);
  if (reply === -1) return 0;
  const known = history.findIndex((e, at) => at > reply && (e.type === 'user_message' || e.type === 'agent_changed'));
  const before = lastSwitchTo(history, to, index);
  return before !== -1 && neverTook(history, before) ? Math.min(known, knownUpTo(history, before)) : known;
}

/** The last thing the agent the switch at `index` brought back said, in a
 *  turn it remembers. -1 when there is none. */
function lastKeptReply(history: readonly AgentEvent[], index: number): number {
  let dropped = false;
  for (const i of ownEventIndexes(history.slice(0, index + 1))) {
    const e = history[i];
    if (e.type === 'result') dropped = !!e.promptDropped;
    else if (!dropped && REPLIES.has(e.type) && !subagentParent(e)) return i;
  }
  return -1;
}

/** The switch that brought the agent `to` before the one at `index`, or -1. */
function lastSwitchTo(history: readonly AgentEvent[], to: string, index: number): number {
  return history.slice(0, index).findLastIndex((e) => e.type === 'agent_changed' && e.to === to);
}

/** Where in `history` what the user agreed to send the agent the switch at
 *  `index` brought starts. For one that had the thread before, not the part
 *  they kept from it then, whether or not it still has its session. */
function agreedFrom(history: readonly AgentEvent[], index: number): number {
  const before = lastSwitchTo(history, (history[index] as AgentChanged).to, index);
  if (before === -1) return 0;
  return (history[before] as AgentChanged).transcript ? agreedFrom(history, before) : before + 1;
}

/**
 * The note that leads the new agent's first message after the switch at
 * `index` of `history`: who had the conversation, what was said that it
 * doesn't know (newest kept when it is long), the files the user attached
 * and which files changed. Null when nothing was said while a returning
 * agent was away. `attachmentsDir` is where attached files are saved, so the
 * note can give their paths. `afresh`: write it for a returning agent whose
 * session is gone. `sending`: the message it leads (its uuid), which is in
 * the history before the switch when the user switched as it was sent.
 */
export function handoffNote(
  history: readonly AgentEvent[], index: number, opts: { attachmentsDir?: string | null; contextWindow?: number; afresh?: boolean; sending?: string } = {},
): string | null {
  const switched = history[index] as AgentChanged;
  const before = history.slice(0, index);
  const isSending = (e: AgentEvent) => e.type === 'user_message' && !!e.uuid && e.uuid === opts.sending;
  const known = opts.afresh ? 0 : knownUpTo(history, index);
  const since = Math.max(known, agreedFrom(history, index));
  const messages = threadMessages(before, firstAgentName(history)).filter((m) => m.index >= since && !isSending(history[m.index]));
  const fileList = changedPaths(before.slice(since));
  /** Attached files and images, as "name: path", in the order sent. */
  const attached: string[] = [];
  for (const e of before.slice(since)) {
    if (isSending(e)) continue;
    if ((e.type === 'user_message' || e.type === 'permission_resolved') && opts.attachmentsDir) {
      for (const a of [...(e.images ?? []), ...(e.files ?? [])]) {
        if (a.name) attached.push(`${a.name}: ${path.join(opts.attachmentsDir, a.file)}`);
      }
    }
  }
  if (known > 0 && messages.length === 0 && fileList.length === 0) return null;

  // Keep the newest messages when it's long: they matter most to carrying on.
  // Whole ones, but for one so long that it would push out the rest.
  const max = handoffChars(opts.contextWindow);
  const kept: string[] = [];
  let size = 0;
  for (const m of messages.toReversed()) {
    const text = line(m, cutTo(m, max / 2));
    if (size + text.length > max && kept.length > 0) {
      const first = messages[0].n;
      kept.unshift(`[${first === m.n ? `message ${m.n}` : `messages ${first} to ${m.n}`} left out: read what you need of them with the thread_read tool (grove-thread)]`);
      break;
    }
    kept.unshift(text);
    size += text.length + 2;
  }

  // Some of its own turns are in there, when it missed something before them.
  const ownToo = known > 0 && messages.some((m) => m.who === switched.toName);
  const intro = known > 0
    ? `Note from Grove Bench, the app running this conversation: while you were away the user ran it on ${switched.fromName}, and has now switched it back to you in the same folder. Below is a transcript of ${ownToo ? 'what you may have missed, with your own turns since then' : 'what was said since your last turn'} (messages only, no tool output). Files may have changed, so read them again for their current state.`
    : `Note from Grove Bench, the app running this conversation: it started with ${firstAgentName(history)}, and the user has switched it to you in the same folder. Below is a transcript of ${since > 0 ? 'the part of it the user chose to send you' : 'it so far'} (messages only, no tool output). The files may have changed since, so read them for their current state.`;
  return [
    intro,
    '',
    '<transcript>',
    kept.length > 0 ? kept.join('\n\n') : '(no messages)',
    '</transcript>',
    ...(attached.length > 0 ? [
      '',
      'Files the user attached, saved outside the project (open them by the absolute path given):',
      ...attached.slice(-50).map((a) => `- ${a}`),
    ] : []),
    ...(fileList.length > 0 ? ['', `Files changed ${since > 0 ? 'since' : 'so far'}: ${fileList.slice(0, 50).join(', ')}${fileList.length > 50 ? `, and ${fileList.length - 50} more` : ''}`] : []),
    '',
    'The user\'s next message follows.',
    '',
  ].join('\n');
}

/** The most one thread_read call returns, in characters. */
export const THREAD_READ_CHARS = 30_000;

/**
 * thread_read: the messages from before the last switch, whole and with the
 * numbers handoffNote gives them, from message `from` to `to`, as many as fit
 * in one call. `offset` goes on inside a message too long for one. Only for
 * an agent the user agreed to send the transcript to (canReadThread).
 */
export function readThread(history: readonly AgentEvent[], { from = 1, to = Infinity, offset = 0 }: { from?: number; to?: number; offset?: number }): string {
  const end = history.findLastIndex((e) => e.type === 'agent_changed');
  if (end === -1) return 'There are no messages from before you had this conversation.';
  const start = agreedFrom(history, end);
  const messages = threadMessages(history.slice(0, end), firstAgentName(history)).filter((m) => m.index >= start);
  const last = messages.at(-1)?.n;
  if (last === undefined) return 'There are no messages from before you had this conversation.';
  if (from > last) return `There is no message ${from}: the last from before you had this conversation is ${last}.`;
  const out: string[] = [];
  let size = 0;
  for (const m of messages) {
    if (m.n < from || m.n > Math.max(from, to)) continue;
    const text = m.n === from ? m.text.slice(offset) : m.text;
    if (size + text.length <= THREAD_READ_CHARS) {
      out.push(line(m, text));
      size += text.length;
      continue;
    }
    // One too long for a call of its own is given in parts.
    if (out.length === 0) {
      const part = cutWhole(text, THREAD_READ_CHARS);
      out.push(line(m, part));
      out.push(`[Message ${m.n} goes on: call thread_read with from: ${m.n}, offset: ${(m.n === from ? offset : 0) + part.length}]`);
    } else {
      out.push(`[More: call thread_read with from: ${m.n}]`);
    }
    break;
  }
  return out.join('\n\n');
}

/** Whether the thread's agent may read what was said before it: the user
 *  agreed to send it when they switched. */
export function canReadThread(history: readonly AgentEvent[]): boolean {
  return lastAgentChange(history)?.transcript === true;
}
