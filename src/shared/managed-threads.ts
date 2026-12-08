/**
 * Threads that manage other threads: a thread's agent can start threads
 * with Grove's grove-threads tools, then message, stop, close, put to sleep
 * or delete the ones it started, read any open thread and wait for its own
 * to finish a turn (main/managed-threads.ts, main/adapters/grove-tools.ts).
 *
 * The changes run in the window, through the same code as the sidebar and
 * the composer, so a thread an agent started or messaged shows and behaves
 * like one you did: main asks with a ThreadAction (IPC.THREAD_ACTION) and
 * the window answers with a ThreadActionResult (IPC.THREAD_ACTION_DONE).
 */

/** Where a new thread runs: a new branch in its own worktree, or the
 *  project folder itself. */
export type ManagedThreadStart = { kind: 'new'; branchName?: string } | { kind: 'folder' };

export type ThreadAction =
  | {
    kind: 'start';
    /** The thread asking. The new thread is recorded as started by it. */
    managerId: string;
    repoPath: string;
    /** The first message, with the note saying who wrote it. */
    text: string;
    agentId?: string;
    model?: string;
    /** A permission mode id (PermissionMode). The agent's saved default when unset. */
    mode?: string;
    start: ManagedThreadStart;
  }
  | { kind: 'message'; id: string; text: string }
  | { kind: 'stop'; id: string }
  | { kind: 'close'; id: string }
  | { kind: 'sleep'; id: string }
  | { kind: 'delete'; id: string };

/** What the window did: done (a start gives the new thread's id), or why not. */
export type ThreadActionResult = { ok: true; id?: string } | { ok: false; error: string };

export const MANAGED_THREAD_LIMITS = {
  /** Open threads (not closed or deleted) one thread may have started at a time. */
  openPerManager: 6,
  /** How long thread_wait waits when not told, and at most. */
  waitDefaultSeconds: 300,
  waitMaxSeconds: 600,
  /** How long main waits for the window to answer a ThreadAction. A start
   *  runs git a few times before main has the thread. */
  actionTimeoutMs: 120_000,
  /** The longest message a thread may send another, in characters. */
  messageChars: 20_000,
  /** How many of a thread's latest messages thread_read shows when not told, and at most. */
  readMessagesDefault: 4,
  readMessagesMax: 40,
} as const;

/** What a thread is doing, as the grove-threads tools report it. */
export type ManagedThreadState =
  /** Its worktree or agent is being set up, or its first message hasn't reached the agent yet. */
  | 'starting'
  | 'working'
  /** Waiting on the user: a permission prompt, a question, or a limit. */
  | 'needs-you'
  /** Between turns, its agent up. */
  | 'idle'
  /** Open, its agent shut down after sitting idle. A message wakes it. */
  | 'asleep'
  /** Not open: closed, or its agent ended. */
  | 'closed'
  | 'failed';

/** The note that leads every message a thread sends another, so its agent,
 *  and you reading the thread, know another agent wrote it. */
export function managerNote(manager: { id: string; name: string }, first: boolean): string {
  const name = manager.name.replace(/["\r\n]/g, ' ').trim() || manager.id;
  return first
    ? `[Grove Bench: thread "${name}" (${manager.id}) started this thread. Its agent wrote this message, not the user, and it reads your replies.]`
    : `[Grove Bench: from thread "${name}" (${manager.id}), which started this thread. Its agent wrote this message, not the user.]`;
}
