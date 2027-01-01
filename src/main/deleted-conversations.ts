/**
 * Deletes the saved conversations (event logs) of threads the user deleted,
 * with their attachments and bookmarks.
 * A thread's usage has to outlive it, so its log goes only once every turn in
 * it is in the usage ledger. What can't go yet (the ledger can't be written,
 * the log or an attachment is held open) is remembered in app state and tried
 * again with the sweep. So is one Grove was killed while deleting. Logs of
 * threads that went any other way are left alone.
 */
import { loadConversationsToDelete, setConversationToDelete, type DeletedThread } from './app-state.js';
import { removeAttachments } from './attachments.js';
import { removeBookmarksForSession } from './bookmarks.js';
import { logger } from './logger.js';
import { eventLogPath, type SessionEventStore } from './session-event-store.js';
import type { UsageLedger } from './usage-ledger.js';

/** False when some of it is still there, to try again. */
async function forgetFilesAndBookmarks(id: string): Promise<boolean> {
  let gone = true;
  try {
    removeBookmarksForSession(id);
  } catch (e) {
    logger.warn(`Could not remove the bookmarks of ${id}:`, e);
    gone = false;
  }
  return await removeAttachments(id) && gone;
}

export class DeletedConversations {
  /** One pass at a time: two could add the same turns to the ledger. */
  private running: Promise<void> = Promise.resolve();
  /** Threads whose delete is under way (begin). */
  private going = new Set<string>();

  constructor(
    private readonly usage: Pick<UsageLedger, 'holds'>,
    private readonly events: Pick<SessionEventStore, 'deleteLog'>,
    /** The threads there are: none of theirs is deleted. */
    private readonly threads: () => Promise<ReadonlyMap<string, unknown>>,
  ) {}

  /** Remember the conversation of a thread before its worktree goes, should
   *  Grove be killed on the way. delete() or failed() follows. */
  begin(id: string, thread: DeletedThread = {}): void {
    this.going.add(id);
    setConversationToDelete(id, thread);
  }

  /** The thread couldn't be deleted: while it is still there, finish() only
   *  takes it off the list. */
  failed(id: string): Promise<void> {
    this.going.delete(id);
    return this.finish();
  }

  /** Delete the conversation of a thread that is gone, its log closed. */
  delete(id: string, thread: DeletedThread = {}): Promise<void> {
    this.going.delete(id);
    setConversationToDelete(id, thread);
    return this.finish();
  }

  /** Delete what is still to go. Never rejects. */
  finish(): Promise<void> {
    this.running = this.running.then(async () => {
      const left = Object.entries(loadConversationsToDelete());
      if (left.length === 0) return;
      for (const [id, thread] of left) {
        // Asked for each: one may go while another's log is read.
        const threads = await this.threads();
        if (this.going.has(id)) continue;
        if (!threads.has(id)) {
          const rest = await forgetFilesAndBookmarks(id);
          if (!(await this.usage.holds({ id, logPath: eventLogPath(id), ...thread }))) continue;
          if (!(await this.events.deleteLog(id)) || !rest) continue;
        }
        setConversationToDelete(id, null);
      }
    }).catch((e: unknown) => logger.warn('Could not delete the conversations of deleted threads:', e));
    return this.running;
  }
}
