/** Back (-1) or forward (1). */
export type HistoryStep = -1 | 1;

const MAX_ENTRIES = 50;

/**
 * The threads opened this run, in order, and where in them the user is: a
 * browser's back and forward (Alt+Left, Alt+Right). Only threads are in it,
 * so back from the landing, the board or a draft is the last one open.
 *
 * The sessions store owns it and says which threads can be gone to, so this
 * imports nothing from there.
 */
export class ThreadHistory {
  private ids = $state.raw<string[]>([]);
  /** The entry for the open thread, or the last one open. */
  private at = $state(-1);

  /** A thread was opened. Nothing to add when it's the one already here,
   *  which is so after go() too. */
  opened(id: string): void {
    if (this.ids[this.at] === id) return;
    this.ids = [...this.ids.slice(0, this.at + 1), id].slice(-MAX_ENTRIES);
    this.at = this.ids.length - 1;
  }

  /** A thread was deleted. */
  forget(id: string): void {
    this.at -= this.ids.slice(0, this.at + 1).filter((x) => x === id).length;
    this.ids = this.ids.filter((x) => x !== id);
  }

  /** The thread one step away. `open` is the one on screen, if any. */
  peek(step: HistoryStep, open: string | null, canGoTo: (id: string) => boolean): string | null {
    return this.ids[this.find(step, open, canGoTo)] ?? null;
  }

  /** Move one step, and give the thread to open. */
  go(step: HistoryStep, open: string | null, canGoTo: (id: string) => boolean): string | null {
    const to = this.find(step, open, canGoTo);
    if (to < 0) return null;
    this.at = to;
    return this.ids[to];
  }

  /** The nearest entry that way that can be gone to, or -1. The open thread
   *  is passed over: with a closed one between two visits to it, going to it
   *  would look as if nothing happened. */
  private find(step: HistoryStep, open: string | null, canGoTo: (id: string) => boolean): number {
    const start = step === -1 && open === null ? this.at : this.at + step;
    for (let i = start; i >= 0 && i < this.ids.length; i += step) {
      if (this.ids[i] !== open && canGoTo(this.ids[i])) return i;
    }
    return -1;
  }
}
