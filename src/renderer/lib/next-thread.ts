/** What nextThread reads of a thread. */
export interface NextThreadCandidate {
  id: string;
  lastActiveAt?: number | null;
  createdAt?: number;
}

/**
 * The thread to open after `from` is done with: one waiting on an answer,
 * else one with something new to read, the latest of each first. Null when
 * nothing wants you.
 */
export function nextThread<T extends NextThreadCandidate>(
  threads: readonly T[],
  from: string,
  is: { waiting: (thread: T) => boolean; unread: (thread: T) => boolean },
): string | null {
  const at = (t: T) => t.lastActiveAt ?? t.createdAt ?? 0;
  const others = threads.filter((t) => t.id !== from).sort((a, b) => at(b) - at(a));
  return (others.find(is.waiting) ?? others.find(is.unread))?.id ?? null;
}
