import crypto from 'node:crypto';
import type { AcpAgentSetting } from '../../../shared/types.js';
import { freeAgentId, goneAgentName } from '../../../shared/acp-agents.js';
import { slugify } from '../../../shared/slug.js';

/**
 * The user's own agents, each with an id of its own. Agents used to be saved
 * without one, and got it at every launch from the first of name and command
 * that gave a usable slug, else a hash of the command. Those keep that id,
 * which the next save writes down, so their threads stay with them when they
 * are renamed. One whose id is taken gets a number after it.
 */
export function withAgentIds<T extends AcpAgentSetting>(agents: readonly T[]): T[] {
  const taken = new Set<string>();
  return agents.map((agent) => {
    const command = agent.command.trim();
    if (!command) return agent; // never started, so it needs none
    const slug = slugify(agent.id) || slugify(agent.name) || slugify(command)
      || `agent-${crypto.createHash('sha1').update(command).digest('hex').slice(0, 8)}`;
    const id = freeAgentId(slug, taken);
    taken.add(id);
    return { ...agent, id };
  });
}

/** Why a thread whose agent is gone from Settings can't start. */
export function removedAgentMessage(adapterId: string): string {
  return `This thread ran on an agent that has been removed (${goneAgentName(adapterId)}). Add it again under the same name in Settings > Agents and restart Grove Bench, or pick another agent for this thread under its message box.`;
}
