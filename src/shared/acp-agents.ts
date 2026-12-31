/** The user's own ACP agents (Settings > Agents), as main and Settings both
 *  read them. */

/** Adapter ids of the user's own ACP agents carry this prefix, so they can't
 *  take a built-in id. */
export const CUSTOM_ACP_PREFIX = 'acp-';

/** What to call an agent that is gone from Settings, whose name went with
 *  it: its id, which was made from that. */
export function goneAgentName(adapterId: string): string {
  return adapterId.startsWith(CUSTOM_ACP_PREFIX) ? adapterId.slice(CUSTOM_ACP_PREFIX.length) : adapterId;
}

/** `id`, or with a number after it when another agent has it already. */
export function freeAgentId(id: string, taken: ReadonlySet<string>): string {
  let free = id;
  for (let n = 2; taken.has(free); n++) free = `${id}-${n}`;
  return free;
}

/** A command without the quotes around it, as File Explorer's Copy as path
 *  gives a path. */
export function unquoted(command: string): string {
  const text = command.trim();
  const inner = /^"([^"]*)"$|^'([^']*)'$/.exec(text);
  return inner ? (inner[1] ?? inner[2]).trim() : text;
}
