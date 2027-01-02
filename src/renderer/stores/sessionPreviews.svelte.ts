import type { SessionPreview } from '../../shared/types.js';

/** How long until a preview main left out is asked for again. */
const ASK_AGAIN_MS = 60_000;

/**
 * Cache of main-process conversation previews (first prompt / last message) for
 * sessions whose messages aren't loaded in the renderer — i.e. stopped sessions.
 * Live sessions derive richer context directly from messageStore; this store is
 * the fallback so sidebar rows and the session finder always have context.
 */
class SessionPreviewStore {
  previews = $state<Record<string, SessionPreview>>({});

  private inFlight = new Set<string>();
  /** When to ask again for the ones main left out (a history it couldn't
   *  read, one held by another program, say). Not at once: a reactive caller
   *  asks on every change. */
  private askAgainAt = new Map<string, number>();

  get(sessionId: string): SessionPreview | null {
    return this.previews[sessionId] ?? null;
  }

  /** Fetch previews for any of the given sessions not yet cached (deduped). */
  async ensure(sessionIds: string[]): Promise<void> {
    const missing = sessionIds.filter((id) => (!(id in this.previews) || this.askAgainAt.has(id))
      && Date.now() >= (this.askAgainAt.get(id) ?? 0) && !this.inFlight.has(id));
    if (missing.length === 0) return;
    for (const id of missing) this.inFlight.add(id);
    try {
      const fetched = await window.groveBench.getSessionPreviews(missing);
      for (const id of missing) {
        if (fetched[id]) this.askAgainAt.delete(id);
        else this.askAgainAt.set(id, Date.now() + ASK_AGAIN_MS);
      }
      this.previews = { ...this.previews, ...fetched };
    } catch (e) {
      console.warn('Failed to fetch session previews:', e);
    } finally {
      for (const id of missing) this.inFlight.delete(id);
    }
  }

  /** Fetch a session's preview anew, keeping the cached one until then.
   *  False if main had none to give. */
  async refresh(sessionId: string): Promise<boolean> {
    this.askAgainAt.set(sessionId, 0);
    await this.ensure([sessionId]);
    return !this.askAgainAt.has(sessionId);
  }

  /** Drop a cached preview, so the next fetch is fresh. */
  invalidate(sessionId: string): void {
    this.askAgainAt.delete(sessionId);
    if (!(sessionId in this.previews)) return;
    const next = { ...this.previews };
    delete next[sessionId];
    this.previews = next;
  }
}

export const sessionPreviewStore = new SessionPreviewStore();
