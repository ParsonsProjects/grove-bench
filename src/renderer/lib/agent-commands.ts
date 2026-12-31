import { agentsStore } from '../stores/agents.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { isSlashCommand } from '../../shared/slash-command.js';
import type { AgentSummary } from '../../shared/types.js';

/** The agent a thread runs on, once the agent list has loaded. */
function threadAgent(sessionId: string): AgentSummary | undefined {
  return agentsStore.get(store.sessions.find((s) => s.id === sessionId)?.agentType ?? agentsStore.defaultId);
}

/** Whether a thread's agent can summarise the thread to free context
 *  (/compact): it says so (capabilities.compact), or lists the command. */
export function canCompact(sessionId: string): boolean {
  return threadAgent(sessionId)?.capabilities.compact === true
    || messageStore.getSystemInfo(sessionId).slashCommands.includes('compact');
}

/** Whether a thread's agent can forget the turns after a rewind point and
 *  carry on from there. Without it, a rewind starts the agent afresh. True
 *  until the agent list loads, as the rewind itself still works. */
export function canRewindThread(sessionId: string): boolean {
  return threadAgent(sessionId)?.capabilities.rewind !== false;
}

/** Grove Bench sees to these itself (submitCommand), whatever the agent lists. */
const OWN_COMMANDS = new Set(['/rewind', '/plan', '/code', '/compact']);

/** Whether a message to a thread is a / command, by main's rule: one its
 *  agent has, not a path or anything else that only starts with a slash. */
export function isThreadCommand(sessionId: string, text: string): boolean {
  return OWN_COMMANDS.has(text.trim()) || isSlashCommand(text, messageStore.getSystemInfo(sessionId).slashCommands);
}
