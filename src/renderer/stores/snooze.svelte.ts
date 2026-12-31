import { SavedThreadState } from './saved-thread-state.svelte.js';

/**
 * Snoozed threads: open ones taken off the lists until a time. What brings
 * one back is in lib/end-snoozes.ts. Its agent isn't touched.
 */
class SnoozeStore extends SavedThreadState<Record<string, number>> {
  /** The thread the snooze dialog is asking about, or null. */
  request = $state<string | null>(null);

  /** When each snoozed thread is due back (epoch ms), by id. */
  get all(): Readonly<Record<string, number>> {
    return this.value;
  }

  /** When the thread is due back, or null when it isn't snoozed. */
  until(sessionId: string): number | null {
    return this.value[sessionId] ?? null;
  }

  has(sessionId: string): boolean {
    return sessionId in this.value;
  }

  set(sessionId: string, until: number): void {
    this.save({ ...this.value, [sessionId]: until });
  }

  end(sessionId: string): void {
    if (!this.has(sessionId)) return;
    const { [sessionId]: _ended, ...rest } = this.value;
    this.save(rest);
  }

  resetForTests(all: Record<string, number> = {}, ready = false): void {
    this.value = all;
    this.ready = ready;
    this.request = null;
  }
}

export const snoozeStore = new SnoozeStore({
  label: 'snooze',
  empty: {},
  read: () => window.groveBench.getSnoozedSessions(),
  write: (all) => window.groveBench.setSnoozedSessions(all),
});
