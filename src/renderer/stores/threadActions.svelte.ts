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
  /** The thread last marked done or snoozed, while Undo is offered
   *  (DoneToast). A snoozed one says until when, and whether it was open
   *  or unread. */
  finished = $state.raw<{ id: string; label: string; snoozed?: { until: number; wasOpen: boolean; wasUnread: boolean } } | null>(null);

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
