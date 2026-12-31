/** How long a line stays once said, where a screen reader's reading keys
 *  can still find it. */
export const ANNOUNCED_MS = 10_000;

/** Lines for a screen reader about what happens out of sight. App draws them
 *  in one live region that is there from the start: one added together with
 *  its text often isn't read. */
class Announcer {
  lines = $state<{ id: number; text: string }[]>([]);
  private nextId = 0;

  /** Said after what is being read. The same words twice are said twice. */
  say(text: string): void {
    const id = this.nextId++;
    this.lines.push({ id, text });
    setTimeout(() => { this.lines = this.lines.filter((l) => l.id !== id); }, ANNOUNCED_MS);
  }
}

export const announcer = new Announcer();
