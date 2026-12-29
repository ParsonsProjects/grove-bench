import { store } from './sessions.svelte.js';
import { ViewsStore } from './views.svelte.js';
import { focusMessageBox } from '../lib/return-focus.js';
import { DEFAULT_BOARD_VIEW_ID, starterBoardViews, type BoardView } from '../../shared/board-views.js';

/** The Board's own saved views (docs/sidebar-views-plan.md, phase 4): which
 *  open threads it shows, and the lanes and card order. Apart from the
 *  sidebar's views. */
export const boardViewsStore = new ViewsStore<BoardView>({
  label: 'board views',
  starters: () => starterBoardViews(),
  defaultId: DEFAULT_BOARD_VIEW_ID,
  blank: () => ({ ...starterBoardViews()[0], icon: 'star' }),
  read: () => window.groveBench.getBoardViews(),
  write: (state) => window.groveBench.setBoardViews(state),
});

/**
 * The board (alpha, the `boardView` setting): whether the main pane shows it,
 * and the quick text filter. How it is laid out is the view in use
 * (boardViewsStore), saved in app state; the text filter isn't, and the
 * board starts closed each time the app starts.
 *
 * The board takes the main pane the way the landing does: no thread is open
 * while it shows. Opening a thread from anywhere (a card, the sidebar, the
 * finder) or the draft closes it (App.svelte, draftStore.open).
 */
class BoardStore {
  /** The main pane shows the board. */
  open = $state(false);
  /** The filter box's text. */
  query = $state('');

  load(): Promise<void> {
    return boardViewsStore.load();
  }

  /** The thread that was open when the board opened, to go back to from
   *  List. Plain: nothing draws it. */
  private returnTo: string | null = null;

  show(): void {
    if (this.open) return;
    this.returnTo = store.activeSessionId;
    this.open = true;
    store.activeSessionId = null;
  }

  /** Back to the list, and to the thread that was open before the board if
   *  it still is (closed meanwhile, it stays closed). */
  showList(): void {
    if (!this.open) return;
    const back = store.sessions.find((s) => s.id === this.returnTo);
    this.close();
    if (!back || !store.isOpenTab(back)) return;
    store.activeSessionId = back.id;
    // The button that did this went with the board.
    focusMessageBox(back.id);
  }

  /** Something else took the main pane: the board closes without going back. */
  close(): void {
    this.open = false;
    this.returnTo = null;
  }

  /** Open a card's thread, with the keyboard in its message box. */
  openThread(id: string): void {
    this.close();
    store.activeSessionId = id;
    store.clearNeedsAttention(id);
    focusMessageBox(id);
  }
}

export const boardStore = new BoardStore();
