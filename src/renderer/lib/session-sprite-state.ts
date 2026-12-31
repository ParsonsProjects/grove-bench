import { threadCutOff } from './cut-off.js';
import type { SessionStatus } from '../../shared/types.js';
import { store } from '../stores/sessions.svelte.js';
import { sessionPreviewStore } from '../stores/sessionPreviews.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { backgroundAgentRunning } from './thread-working.js';
import { agentSpriteState, type AgentSpriteState } from './agent-sprite.js';
import { lastTurnFailed } from './turns.js';
import { sessionRepoColor } from './session-repo-color.js';

/** Whether an open thread's first message waits in its paused queue: Grove
 *  Bench, or the thread, was closed before the agent had it. You may well
 *  think the agent is on it. Other queues a restart paused wait quietly. */
export function firstMessageUnsent(sessionId: string): boolean {
  if (!messageStore.isQueuePaused(sessionId) || messageStore.getIsRunning(sessionId)) return false;
  const session = store.sessions.find((s) => s.id === sessionId);
  return !!session && store.isOpenTab(session) && messageStore.getQueue(sessionId).some((m) => m.first);
}

/** Whether nothing goes on in a thread until you do something: answer its
 *  agent, say what to do with a turn cut off when Grove Bench stopped, or
 *  send its first message. The sidebar, the board, the taskbar badge and
 *  Done all go by this. */
export function threadWaitsForYou(sessionId: string): boolean {
  return messageStore.needsInput(sessionId) || threadCutOff(sessionId) !== null || firstMessageUnsent(sessionId);
}

/** Whether an open thread's last turn ended with an error. It stays so until
 *  another runs: looking at it doesn't put it right. Read from its messages
 *  once loaded, else from main's preview of its history. */
export function threadFailed(session: { id: string; status: SessionStatus }): boolean {
  if (!store.isOpenTab(session) || messageStore.getIsRunning(session.id)) return false;
  const messages = messageStore.getMessages(session.id);
  return messages.length > 0
    ? lastTurnFailed(messages, messageStore.hasOlderEvents(session.id))
    : !!sessionPreviewStore.get(session.id)?.failed;
}

/**
 * The state a conversation's character shows in the sidebar. The wake-up
 * scene uses it too, so the character wears the same colour in both.
 * `destroying` is tracked by the sidebar, which runs the removal.
 *
 * A tab restored at startup, or whose agent ended by itself, is 'stopped'
 * until it reconnects, but it is still open, not closed, so it shows as
 * sleeping: agent off until opened.
 */
export function sessionSpriteState(session: { id: string; status: SessionStatus }, destroying = false): AgentSpriteState {
  const waitingTab = session.status === 'stopped' && !!store.deferredResume[session.id];
  return agentSpriteState({
    destroying,
    status: waitingTab ? 'sleeping' : session.status,
    hasPending: threadWaitsForYou(session.id),
    isRunning: messageStore.getIsRunning(session.id),
    backgroundAgent: backgroundAgentRunning(session),
    failed: threadFailed(session),
    needsAttention: store.isUnread(session),
  });
}

/**
 * A conversation's agent for a grove scene (`GroveEmptyState`'s `agent`),
 * looking as it does in the sidebar. Null for an unknown conversation.
 */
export function conversationAgent(sessionId: string): { seed: string; state: AgentSpriteState; projectColor: string | null } | null {
  const session = store.sessions.find((s) => s.id === sessionId);
  return session ? { seed: sessionId, state: sessionSpriteState(session), projectColor: sessionRepoColor(sessionId) } : null;
}
