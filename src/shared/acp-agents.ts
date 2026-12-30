/** The user's own ACP agents (Settings > Agents), as main and Settings both
 *  read them. */

/** Adapter ids of the user's own ACP agents carry this prefix, so they can't
 *  take a built-in id. */
export const CUSTOM_ACP_PREFIX = 'acp-';

/** `id`, or with a number after it when another agent has it already. */
export function freeAgentId(id: string, taken: ReadonlySet<string>): string {
  let free = id;
  for (let n = 2; taken.has(free); n++) free = `${id}-${n}`;
  return free;
}
