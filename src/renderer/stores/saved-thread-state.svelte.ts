/** How often, and how many times, to ask again while app-state.json can't be
 *  read (a passing lock, usually an antivirus scan). */
const LOAD_RETRY_MS = 1000;
const LOAD_ATTEMPTS = 5;

interface SavedAs<T> {
  /** For the log. */
  label: string;
  empty: T;
  /** Null while app-state.json can't be read. */
  read: () => Promise<T | null>;
  write: (value: T) => void;
}

/**
 * Something the user set on threads (To do, a pin, a snooze), saved through
 * main in app-state.json. What it holds for threads that didn't load this
 * run (their project folder is missing) stays, so it is still there when
 * they come back.
 */
export class SavedThreadState<T extends object> {
  protected value = $state.raw() as T;
  /** The saved value has been read. Until then nothing is saved, so one that
   *  failed to load can't be written over the real one, and the menu doesn't
   *  offer it. */
  ready = $state(false);

  constructor(private readonly as: SavedAs<T>) {
    this.value = as.empty;
  }

  async load(retryMs = LOAD_RETRY_MS): Promise<void> {
    for (let attempt = 1; attempt <= LOAD_ATTEMPTS; attempt++) {
      try {
        const value = await this.as.read();
        if (value) {
          this.value = value;
          this.ready = true;
          return;
        }
      } catch (e) {
        console.warn(`[${this.as.label}] could not load:`, e);
      }
      if (attempt < LOAD_ATTEMPTS) await new Promise((r) => setTimeout(r, retryMs));
    }
    console.warn(`[${this.as.label}] app-state.json stayed unreadable; off until the next launch`);
  }

  /** Apply and save a change. Refused until the saved value has been read. */
  protected save(next: T): void {
    if (!this.ready) return;
    this.value = next;
    this.as.write(next);
  }
}

/** A flag that a thread has or hasn't. */
export class ThreadFlagStore extends SavedThreadState<string[]> {
  // Every sidebar row looks itself up.
  private idSet = $derived(new Set(this.value));

  /** Flagged thread ids, oldest first. */
  get ids(): string[] {
    return this.value;
  }

  set ids(ids: string[]) {
    this.value = ids;
  }

  has(sessionId: string): boolean {
    return this.idSet.has(sessionId);
  }

  set(sessionId: string, on: boolean): void {
    if (on === this.has(sessionId)) return;
    this.save(on ? [...this.ids, sessionId] : this.ids.filter((id) => id !== sessionId));
  }

  /** Drop the flag of a thread that was deleted. */
  forget(sessionId: string): void {
    this.set(sessionId, false);
  }
}
