import { plainModelAttemptKey } from './plain-model.js';
import type { PlainModelJob } from '../shared/plain-model.js';

/** How often an automatic job was tried or failed, per thread, so a broken
 *  one stops being asked. Starts again when something else does the job: the
 *  agent's failures say nothing about the model API, nor one model's about
 *  the next. */
export class JobAttempts {
  private counts = new Map<string, { key: string; count: number }>();

  constructor(private readonly job: PlainModelJob) {}

  get(id: string): number {
    const saved = this.counts.get(id);
    return saved?.key === plainModelAttemptKey(this.job) ? saved.count : 0;
  }

  set(id: string, count: number): void {
    this.counts.set(id, { key: plainModelAttemptKey(this.job), count });
  }

  delete(id: string): void {
    this.counts.delete(id);
  }
}
