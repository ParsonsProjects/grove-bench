/** One thing a thread's menu does. */
export interface ThreadAction {
  label: string;
  icon: 'rename' | 'folder' | 'export' | 'destroy' | 'add' | 'close' | 'ungroup' | 'todo' | 'unread' | 'read' | 'link';
  action: () => void;
  variant?: 'destructive';
  separator?: boolean;
}

interface Provided {
  /** A thread's menu: rename, group, export, close, delete. */
  items: (sessionId: string) => ThreadAction[];
  /** Close a thread that's dealt with and open the next that wants you. */
  finish: (sessionId: string) => void;
}

/**
 * What can be done to a thread, for its row's right-click menu and its own
 * header. The sidebar holds the dialogs these open, and is always mounted,
 * so it provides them.
 */
class ThreadActionsStore {
  private provided = $state.raw<Provided | null>(null);
  /** The thread last marked done, while Undo is offered (DoneToast). */
  finished = $state.raw<{ id: string; label: string } | null>(null);
  /** A thread whose branch popup should open (StatusBarBranch takes it). */
  branchPopup = $state<string | null>(null);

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

  /** From a button outside the popup: after that click has gone by, as a
   *  click outside an open popup closes it. */
  openBranchPopup(sessionId: string) {
    setTimeout(() => { this.branchPopup = sessionId; });
  }
}

export const threadActionsStore = new ThreadActionsStore();
