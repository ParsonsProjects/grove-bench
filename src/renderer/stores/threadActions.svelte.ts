/** One thing a thread's menu does. */
export interface ThreadAction {
  label: string;
  icon: 'rename' | 'folder' | 'export' | 'destroy' | 'add' | 'close' | 'ungroup' | 'todo' | 'unread' | 'read' | 'link' | 'pin' | 'snooze';
  action: () => void;
  variant?: 'destructive';
  separator?: boolean;
  /** With `title` saying why. */
  disabled?: boolean;
  title?: string;
}

/** A thread as it was before it was closed or snoozed, for Undo to put back. */
export interface ThreadBefore {
  id: string;
  label: string;
  /** It was the one on screen. */
  wasOpen: boolean;
  wasUnread: boolean;
  /** When it was due back, if it was snoozed already. */
  snoozedUntil: number | null;
}

export interface Finished {
  what: 'Done with' | 'Closed' | 'Snoozed';
  threads: ThreadBefore[];
  /** When a snoozed one comes back. */
  until?: number;
}

interface Provided {
  /** A thread's menu: rename, group, export, close, delete. */
  items: (sessionId: string) => ThreadAction[];
  /** Close a thread that's dealt with and open the next that wants you. */
  finish: (sessionId: string) => void;
  /** Open a thread and go to its message box, wherever the keyboard is. */
  open: (sessionId: string) => void;
}

/**
 * What can be done to a thread, for its row's right-click menu and its own
 * header. The sidebar holds the dialogs these open, and is always mounted,
 * so it provides them.
 */
class ThreadActionsStore {
  private provided = $state.raw<Provided | null>(null);
  /** The threads last closed or snoozed, while Undo is offered (DoneToast). */
  finished = $state.raw<Finished | null>(null);

  /** Returns what takes them away again. */
  provide(actions: Provided): () => void {
    this.provided = actions;
    return () => { if (this.provided === actions) this.provided = null; };
  }

  for(sessionId: string): ThreadAction[] {
    return this.provided?.items(sessionId) ?? [];
  }

  finish(sessionId: string) {
    this.provided?.finish(sessionId);
  }

  open(sessionId: string) {
    this.provided?.open(sessionId);
  }
}

export const threadActionsStore = new ThreadActionsStore();
