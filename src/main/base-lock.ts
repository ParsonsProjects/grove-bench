/**
 * Keeps the timer's updates of a project's base branch (base-updates.ts) and
 * what someone is waiting for apart: two fetches of one branch at once can
 * fail each other ("cannot lock ref"), and a thread starting in the project
 * folder shouldn't read files that are being changed.
 */

/** The longest anyone waits for an update under way. */
const WAIT_MS = 30_000;

/** The update under way in a project, and how many fetches someone is
 *  waiting for there, by folder. */
const updating = new Map<string, Promise<void>>();
const fetching = new Map<string, number>();

/** Run an update from the timer, which the others here wait for. */
export async function asBaseUpdate<T>(repoPath: string, update: () => Promise<T>): Promise<T> {
  const running = update();
  updating.set(repoPath, running.then(() => {}, () => {}));
  try {
    return await running;
  } finally {
    updating.delete(repoPath);
  }
}

/** Whether someone waits for a fetch there: no update starts meanwhile. */
export const isBaseTaken = (repoPath: string): boolean => fetching.has(repoPath);

/** Wait for an update under way in a project, if there is one. */
export async function baseUpdateOver(repoPath: string): Promise<void> {
  const update = updating.get(repoPath);
  if (!update) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([update, new Promise<void>((resolve) => { timer = setTimeout(resolve, WAIT_MS); })]);
  clearTimeout(timer);
}

/** Run a fetch in a project that someone is waiting for: after an update
 *  under way there, and with none started meanwhile. */
export async function withBaseToItself<T>(repoPath: string, work: () => Promise<T>): Promise<T> {
  fetching.set(repoPath, (fetching.get(repoPath) ?? 0) + 1);
  try {
    await baseUpdateOver(repoPath);
    return await work();
  } finally {
    const left = (fetching.get(repoPath) ?? 1) - 1;
    if (left > 0) fetching.set(repoPath, left);
    else fetching.delete(repoPath);
  }
}
