/**
 * One call of an agent's browser tool while it runs: whether it may still
 * act on the page, and what of it has been sent there. A call ends early when
 * it takes too long, when the agent stops waiting for it (Stop) and when its
 * thread or page closes. From then on it sends nothing more, so an action
 * reported as failed can't happen later behind the agent's back.
 */
export class PreviewCall {
  /** Why it ended early, if it did. */
  ended: Error | null = null;
  private readonly sent: string[] = [];
  private end!: (why: Error) => void;
  private readonly untilEnd = new Promise<never>((_, reject) => { this.end = reject; });

  /** `action`: what the call does to the page ("The click"), for one that
   *  acts on it. */
  constructor(private readonly action?: string) {
    this.untilEnd.catch(() => {});
  }

  cancel(why: string): void {
    if (this.ended) return;
    this.ended = new Error([why, this.outcome()].filter(Boolean).join(' '));
    this.end(this.ended);
  }

  /** Throws once the call has ended early. */
  check(): void {
    if (this.ended) throw this.ended;
  }

  /** Wait for `promise`, but not past the call's end. */
  wait<T>(promise: Promise<T>): Promise<T> {
    return Promise.race([promise, this.untilEnd]);
  }

  /** Say that `what` goes to the page now. Throws if it mustn't any more. */
  sending(what: string): void {
    this.check();
    if (!this.sent.includes(what)) this.sent.push(what);
  }

  private outcome(): string {
    if (!this.action) return '';
    if (this.sent.length === 0) return `${this.action} was not sent to the page, so it won't happen.`;
    const [first, ...rest] = this.sent;
    const what = [first, ...rest].join(' and ');
    return `${what} ${rest.length > 0 ? 'were' : 'was'} sent to the page, so it may have happened, or may still happen. Look at the page before you try again.`;
  }
}
