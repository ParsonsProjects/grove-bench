/**
 * Moving through the sidebar's list with the keyboard. The list is one Tab
 * stop: Up, Down, Home and End go through its headings and rows
 * (Sidebar.svelte), and the keyboard follows a thread whose row moves.
 * Ctrl+1 to Ctrl+9 open the first threads in it.
 */

/** A heading, a thread's row or the draft's, in the order they are listed. */
export interface NavItem {
  /** Its own place in the list: a thread can be listed under two headings. */
  key: string;
  /** The thread, for a row. */
  thread?: string;
}

/** The rows Ctrl+1 to Ctrl+9 open, in order: the first nine threads, each at
 *  its first row. */
export function numberedRows(items: readonly NavItem[]): Required<NavItem>[] {
  const rows = new Map<string, Required<NavItem>>();
  for (const { key, thread } of items) {
    if (rows.size === 9) break;
    if (thread !== undefined && !rows.has(thread)) rows.set(thread, { key, thread });
  }
  return [...rows.values()];
}

/** Where a key goes from `key`, or null for a key the list doesn't use.
 *  Stops at the ends, as Windows lists do. */
export function navStep(items: readonly NavItem[], key: string, pressed: string): string | null {
  const last = items.length - 1;
  const at = items.findIndex((i) => i.key === key);
  const to = pressed === 'ArrowDown' ? at + 1
    : pressed === 'ArrowUp' ? at - 1
      : pressed === 'Home' ? 0
        : pressed === 'End' ? last
          : null;
  return to === null ? null : items[Math.min(last, Math.max(0, to))]?.key ?? null;
}

/**
 * The item to be on after the list changed, given the one it was on: the
 * same one, or the thread's row under another heading. With the thread
 * gone, the next thread's row, else the one before, else the nearest
 * heading above, else the first item. Null when nothing is listed.
 */
export function navFollow(before: readonly NavItem[], now: readonly NavItem[], key: string): string | null {
  const find = (item: NavItem | undefined): string | undefined =>
    item && (now.find((i) => i.key === item.key) ?? (item.thread ? now.find((i) => i.thread === item.thread) : undefined))?.key;
  const same = find({ key });
  if (same) return same;
  const at = before.findIndex((i) => i.key === key);
  if (at < 0) return now[0]?.key ?? null;
  const after = before.slice(at + 1);
  const above = before.slice(0, at).reverse();
  const candidates = [before[at], ...after.filter((i) => i.thread), ...above.filter((i) => i.thread), ...above];
  for (const item of candidates) {
    const found = find(item);
    if (found) return found;
  }
  return now[0]?.key ?? null;
}
