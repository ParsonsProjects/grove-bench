/** Whether an agent reads a message as a command, which must lead the text.
 *  `commands`: the ones it has, by name. One it hasn't listed counts too when
 *  it is one word that could name a command: its list may be from before a
 *  skill was added, and a command sent as a message doesn't run, while a
 *  message sent as a command only goes without what Grove adds to it. A path
 *  (`/api/users returns 500`) isn't one. */
export function isSlashCommand(text: string, commands: readonly string[] = []): boolean {
  const name = /^\s*\/(\S+)/.exec(text)?.[1];
  if (!name) return false;
  return commands.includes(name) || (/^[\p{L}\p{M}\p{N}_:-]+$/u.test(name) && /\p{L}/u.test(name));
}
