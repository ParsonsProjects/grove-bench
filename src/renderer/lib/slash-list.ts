/** The commands or skills a / list shows for what is typed after the slash:
 *  the one of that name, then those that start with it, then those that hold
 *  it, each in the order given. */
export function matchCommands<T extends { name: string }>(items: readonly T[], typed: string): T[] {
  const q = typed.toLowerCase();
  const ranks: T[][] = [[], [], []];
  for (const item of items) {
    const name = item.name.toLowerCase();
    if (name.includes(q)) ranks[name === q ? 0 : name.startsWith(q) ? 1 : 2].push(item);
  }
  return ranks.flat();
}
