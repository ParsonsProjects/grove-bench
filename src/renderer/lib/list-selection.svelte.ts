import { untrack } from 'svelte';

/** Which row the keys are on in a list over a message box. Kept by what the
 *  row is (its key), not its place, so rows that arrive or move while you
 *  choose don't put the keys on another one. What is typed changing starts
 *  it over. Made while a component is set up. */
export class ListSelection {
  #key = $state<string>();
  #keys: () => readonly string[];
  #start: () => number;
  /** The row's place, or -1 with no rows, or when the row it was on is gone:
   *  a key press then has to find another (`settle`). */
  readonly index = $derived.by(() => (this.#key === undefined ? -1 : this.#rows.indexOf(this.#key)));
  readonly #rows = $derived.by(() => apart(this.#keys()));

  /** `start`: the row a list begins on. */
  constructor(keys: () => readonly string[], typed: () => unknown, start: () => number = () => 0) {
    this.#keys = keys;
    this.#start = start;
    let last: unknown;
    $effect.pre(() => {
      const now = typed();
      const rows = this.#rows;
      untrack(() => {
        if (now === last && this.#key !== undefined) return;
        last = now;
        this.#key = rows[start()];
      });
    });
  }

  select(index: number) {
    this.#key = this.#rows[index];
  }

  /** Whether the keys are on a row, for one that picks it. If theirs is gone
   *  they go to the first instead, to be seen before it is picked. */
  settle(): boolean {
    if (this.index >= 0) return true;
    this.select(this.#start());
    return false;
  }
}

/** The keys, with a number on one that comes again: two skills can share a
 *  name. */
function apart(keys: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return keys.map((key) => {
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n === 0 ? key : `${key}\n${n}`;
  });
}
