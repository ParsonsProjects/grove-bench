/**
 * Names one of a thread's checkouts, for what is kept or asked per checkout
 * (its branch, PR, checks and comments): the thread's own project by the
 * thread's id alone, a linked project (docs/linked-projects-plan.md) by the
 * thread's id and the project's folder. Thread ids never hold a colon.
 */
const SEPARATOR = '::';

export function checkoutId(threadId: string, linkedRepo?: string | null): string {
  return linkedRepo ? `${threadId}${SEPARATOR}${linkedRepo}` : threadId;
}

export function parseCheckoutId(id: string): { threadId: string; linkedRepo: string | null } {
  const at = id.indexOf(SEPARATOR);
  return at < 0 ? { threadId: id, linkedRepo: null } : { threadId: id.slice(0, at), linkedRepo: id.slice(at + SEPARATOR.length) };
}

/** The thread a checkout is of. */
export function threadOf(id: string): string {
  return parseCheckoutId(id).threadId;
}
