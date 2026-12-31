import { messageStore } from '../stores/messages.svelte.js';
import { formatResetTime } from './reset-time.js';

/** Seconds until a held steer goes to the agent. */
export function secondsLeft(sendAt: number, now: number): number {
  return Math.max(1, Math.ceil((sendAt - now) / 1000));
}

/** What waits to go to a thread's agent, in a few words ("3 queued, paused"),
 *  or '' for nothing. A held steer's countdown comes first: it can only be
 *  taken back until then. */
export function queueSummary(sessionId: string, now: number): string {
  const steers = messageStore.getSteers(sessionId);
  const queued = messageStore.getShownQueue(sessionId).length;
  const held = steers.find((s) => s.phase === 'holding');
  const resumeAt = messageStore.getQueueResumeAt(sessionId);
  const pause = !messageStore.isQueuePaused(sessionId) ? '' : resumeAt === null ? ', paused' : `, resumes ${formatResetTime(resumeAt / 1000)}`;
  return [
    held ? `steering in ${secondsLeft(held.sendAt, now)}s` : steers.length > 0 ? `${steers.length} steering` : '',
    queued > 0 ? `${queued} queued${pause}` : '',
  ].filter(Boolean).join(' · ');
}

/** The time for those countdowns, which ticks only while a steer is held.
 *  Call it as a component is set up. */
export function steerClock(sessionId: () => string): { readonly now: number } {
  let now = $state(Date.now());
  $effect(() => {
    if (!messageStore.getSteers(sessionId()).some((s) => s.phase === 'holding')) return;
    now = Date.now();
    const timer = setInterval(() => (now = Date.now()), 250);
    return () => clearInterval(timer);
  });
  return { get now() { return now; } };
}
