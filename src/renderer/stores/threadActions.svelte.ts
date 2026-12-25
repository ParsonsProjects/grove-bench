/** One thing a thread's menu does. */
export interface ThreadAction {
  label: string;
  icon: 'rename' | 'folder' | 'export' | 'destroy' | 'add' | 'close' | 'ungroup' | 'todo' | 'unread' | 'read' | 'link';
  action: () => void;
  variant?: 'destructive';
  separator?: boolean;
}

/**
 * What can be done to a thread (rename, group, export, close, delete), for
 * its row's right-click menu and the menu in its own header. The sidebar
 * holds the dialogs those open, and is always mounted, so it provides them.
 */
class ThreadActionsStore {
  private items = $state.raw<((sessionId: string) => ThreadAction[]) | null>(null);

  /** Returns what takes them away again. */
  provide(items: (sessionId: string) => ThreadAction[]): () => void {
    this.items = items;
    return () => { if (this.items === items) this.items = null; };
  }

  for(sessionId: string): ThreadAction[] {
    return this.items?.(sessionId) ?? [];
  }
}

export const threadActionsStore = new ThreadActionsStore();
