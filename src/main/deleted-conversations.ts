/**
 * Deletes the saved conversations (event logs) of threads the user deleted.
 * A thread's usage has to outlive it, so its log goes only once every turn in
 * it is in the usage ledger. What can't go yet (the ledger can't be written,
 * the log is held open) is remembered in app state and tried again with the
 * sweep. Logs of threads that went any other way are left alone.
 */
import { loadConversationsToDelete, setConversationToDelete, type DeletedThread } from './app-state.js';
import { logger } from './logger.js';
import { eventLogPath, type SessionEventStore } from './session-event-store.js';
import type { UsageLedger } from './usage-ledger.js';

export class DeletedConversations {
  /** One pass at a time: two could add the same turns to the ledger. */
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly usage: Pick<UsageLedger, 'holds'>,
    private readonly events: Pick<SessionEventStore, 'deleteLog'>,
    /** The threads there are: none of theirs is deleted. */
    private readonly threads: () => Promise<ReadonlyMap<string, unknown>>,
  ) {}

  /** Delete the conversation of a thread that is gone, its log closed. */
  delete(id: string, thread: DeletedThread = {}): Promise<void> {
    setConversationToDelete(id, thread);
    return this.finish();
  }

  /** Delete what is still to go. Never rejects. */
  finish(): Promise<void> {
    this.running = this.running.then(async () => {
      const left = Object.entries(loadConversationsToDelete());
      if (left.length === 0) return;
      const threads = await this.threads();
      for (const [id, thread] of left) {
        if (!threads.has(id)) {
          if (!(await this.usage.holds({ id, logPath: eventLogPath(id), ...thread }))) continue;
          if (!(await this.events.deleteLog(id))) continue;
        }
        setConversationToDelete(id, null);
      }
    }).catch((e: unknown) => logger.warn('Could not delete the conversations of deleted threads:', e));
    return this.running;
  }
}
