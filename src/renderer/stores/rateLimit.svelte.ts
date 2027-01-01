export interface RateLimitState {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  resetsAt?: number;
  utilization?: number;
  rateLimitType?: string;
  /** Past the plan's limit, but extra usage (overage) lets requests go on. */
  extraUsage?: boolean;
}

/** The longest wait between looks at the clock (ms). A timer stands still
 *  while the PC sleeps, and can't hold more than 24.8 days. */
const MAX_WAIT_MS = 60_000;

const hasReset = (state: RateLimitState): boolean => !!state.resetsAt && state.resetsAt * 1000 <= Date.now();

/** Tracks the latest rate-limit status reported for each session. */
class RateLimitStore {
  bySession = $state<Record<string, RateLimitState>>({});

  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // The PC may have slept past a reset.
    window.addEventListener('focus', () => this.dropReset());
    document.addEventListener('visibilitychange', () => this.dropReset());
  }

  /** The latest status, or null once its window has reset: history replay
   *  brings back old events, and a live one stops applying at its reset. */
  get(sessionId: string): RateLimitState | null {
    const state = this.bySession[sessionId];
    if (!state) return null;
    return hasReset(state) ? null : state;
  }

  set(sessionId: string, state: RateLimitState): void {
    this.bySession[sessionId] = state;
    this.wait();
  }

  /** Forget the limits that have reset, so what shows them is told. */
  private dropReset(): void {
    for (const [id, state] of Object.entries(this.bySession)) {
      if (hasReset(state)) this.destroy(id);
    }
    this.wait();
  }

  /** Look again when the next limit resets, or in a minute. */
  private wait(): void {
    clearTimeout(this.timer);
    const resets = Object.values(this.bySession).flatMap((s) => (s.resetsAt ? [s.resetsAt * 1000] : []));
    if (resets.length === 0) return;
    this.timer = setTimeout(() => this.dropReset(), Math.min(Math.max(Math.min(...resets) - Date.now(), 0), MAX_WAIT_MS));
  }

  destroy(sessionId: string): void {
    const { [sessionId]: _drop, ...rest } = this.bySession;
    this.bySession = rest;
  }
}

export const rateLimitStore = new RateLimitStore();
