import type { SessionStatus } from '../../shared/types.js';
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';

type Thread = { id: string; status: SessionStatus };

/** Whether the thread's agent is up, so the background work it started
 *  (agents, shells, monitors) can still be running. Closing the thread or
 *  letting it sleep shuts the agent down, and that work with it, though its
 *  tasks stay listed until it starts again (main then sends an empty task
 *  list). */
export function agentUp(thread: Thread): boolean {
  return thread.status === 'running';
}

/** Whether a background agent is still running for the thread (only while
 *  its agent is up). */
export function backgroundAgentRunning(thread: Thread): boolean {
  return agentUp(thread) && backgroundTaskStore.hasRunningAgent(thread.id);
}

/** Same, for the open thread's own panels, which have only its id. */
export function agentsInBackground(sessionId: string): boolean {
  const thread = store.sessions.find((s) => s.id === sessionId);
  return !!thread && backgroundAgentRunning(thread);
}

/** Whether a thread is in the middle of a turn or has a background agent
 *  running. Closing it, restarting to update, or rewriting its checkout
 *  would cut that work off, so they ask or wait first. Starting up and
 *  installing show blue too, but aren't counted here. */
export function threadWorking(sessionId: string): boolean {
  return messageStore.getIsRunning(sessionId) || agentsInBackground(sessionId);
}
