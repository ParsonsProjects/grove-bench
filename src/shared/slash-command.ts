/** Whether an agent reads a message as a command, which must lead the text.
 *  `commands`: the ones it has, by name. Without them (an agent reports them
 *  as it starts) anything that looks like one is, but not a path. Grove Bench
 *  sees to /clear itself, whatever the agent has. */
export function isSlashCommand(text: string, commands: readonly string[] = []): boolean {
  const name = /^\s*\/([A-Za-z]\S*)/.exec(text)?.[1];
  if (!name) return false;
  return name === 'clear' || (commands.length > 0 ? commands.includes(name) : !name.includes('/'));
}
