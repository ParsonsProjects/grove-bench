/**
 * Prompts Claude schedules for itself: CronCreate (repeating or one-time)
 * and ScheduleWakeup (the next run of a /loop). Claude Code runs them inside
 * its own process, as turns it starts itself, and never lists them among its
 * background tasks. Grove has to know of them, or idle sleep would end the
 * process they wait in (sleepRefusal, agent-session.ts).
 *
 * Two sources, as neither has it all:
 *
 * - What the tools return, which gives the times. The only one that has
 *   prompts saved in the project's folder (`durable`), and the only one
 *   after a turn the user stopped, as no Stop hook runs then.
 * - The Stop hook's `session_crons`, Claude Code's own list as each turn
 *   ends, without the saved ones. One that is no longer on it has run,
 *   expired or been deleted.
 *
 * When a conversation is resumed, Claude Code brings back its repeating
 * prompts and the one-time ones still ahead, but no wakeup, and none from
 * before a /clear. Saved prompts it reads from .claude/scheduled_tasks.json.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentEvent, ScheduledPrompt } from '../../shared/types.js';
import { isRecord } from '../persisted-state.js';

type SDKMessage = import('@anthropic-ai/claude-agent-sdk').SDKMessage;

/** Claude has one wakeup at a time: the next takes the last one's place. */
const WAKEUP_ID = 'wakeup';

/** How long past its time a one-time prompt still counts, for Claude to get
 *  round to it. Its turn has started by then, or it isn't coming. */
export const DUE_GRACE_MS = 2 * 60_000;

/** Whether any of `prompts` is still to run. */
export function hasPendingPrompt(prompts: readonly ScheduledPrompt[] | undefined, now = Date.now()): boolean {
  return !!prompts?.some((p) => (p.dueAt !== undefined ? now < p.dueAt + DUE_GRACE_MS : p.expiresAt === undefined || now < p.expiresAt));
}

/** The prompts the thread's history says were scheduled last in the
 *  conversation it is in now: another agent, or a new conversation, doesn't
 *  have those from before it. */
export function lastScheduledPrompts(events: readonly AgentEvent[]): ScheduledPrompt[] {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === 'scheduled_prompts') return e.prompts;
    if (e.type === 'agent_changed' || (e.type === 'status' && e.newConversation)) return [];
  }
  return [];
}

/** Those of `prompts` Claude Code brings back when it resumes the
 *  conversation in `cwd`. It leaves the saved ones out when it starts
 *  without the project's settings (`projectSettings` false). */
export async function resumedPrompts(prompts: readonly ScheduledPrompt[], cwd: string, projectSettings: boolean, now = Date.now()): Promise<ScheduledPrompt[]> {
  const kept = prompts.filter((p) => !p.untilExit && (projectSettings || !p.saved) && (p.dueAt ?? p.expiresAt ?? Infinity) > now);
  if (!kept.some((p) => p.saved)) return kept;
  const saved = await savedPromptIds(cwd);
  return kept.filter((p) => !p.saved || saved.has(p.id));
}

/** The ids of the prompts saved in the project's folder. */
async function savedPromptIds(cwd: string): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    const file: unknown = JSON.parse(await readFile(path.join(cwd, '.claude', 'scheduled_tasks.json'), 'utf8'));
    const tasks: unknown = isRecord(file) ? file.tasks : null;
    if (Array.isArray(tasks)) for (const task of tasks) if (isRecord(task) && typeof task.id === 'string') ids.add(task.id);
  } catch { /* none saved, or not readable: none to wait for */ }
  return ids;
}

export class ScheduleTracker {
  private prompts: ScheduledPrompt[];
  /** The list as last reported, to say so only when it changed. */
  private reported: string;

  /** `prompts`: those a resumed conversation starts with (resumedPrompts). */
  constructor(prompts: readonly ScheduledPrompt[] = []) {
    this.prompts = [...prompts];
    this.reported = JSON.stringify(this.prompts);
  }

  /** Read what a scheduling tool returned, or that a /clear started a new
   *  conversation. `toolNames` names each tool call by its id. */
  observe(message: SDKMessage, toolNames: ReadonlyMap<string, string>, now = Date.now()): void {
    if (message.type === 'conversation_reset') {
      // They run on, but only until the process ends.
      this.prompts = this.prompts.map((p) => (p.saved ? p : { ...p, untilExit: true as const }));
      return;
    }
    if (message.type !== 'user') return;
    const result: unknown = message.tool_use_result;
    const content = message.message?.content;
    if (!isRecord(result) || !Array.isArray(content)) return;
    const block = content.find((c) => c.type === 'tool_result');
    if (!block || block.type !== 'tool_result') return;
    switch (toolNames.get(block.tool_use_id)) {
      case 'CronCreate':
        if (typeof result.id === 'string') this.created(result.id, result, now);
        break;
      case 'CronDelete':
        this.drop((p) => p.id === result.id || (result.endedLoopWakeup === true && p.id === WAKEUP_ID));
        break;
      case 'ScheduleWakeup':
        this.drop((p) => p.id === WAKEUP_ID);
        if (!result.stopped && typeof result.scheduledFor === 'number') {
          this.prompts.push({ id: WAKEUP_ID, dueAt: result.scheduledFor, untilExit: true });
        }
        break;
    }
  }

  private created(id: string, result: Record<string, unknown>, now: number): void {
    const saved = result.durable === true ? { saved: true as const } : {};
    this.drop((p) => p.id === id);
    if (result.recurring === true) {
      // 0 is never (CronCreateOutput).
      const expires = typeof result.maxAgeMs === 'number' && result.maxAgeMs > 0 ? { expiresAt: now + result.maxAgeMs } : {};
      this.prompts.push({ id, recurring: true, ...expires, ...saved });
    } else if (typeof result.nextFireAt === 'number') {
      this.prompts.push({ id, dueAt: result.nextFireAt, ...saved });
    }
  }

  /** Claude Code's own list as a turn ends (the Stop hook's session_crons).
   *  Saved prompts aren't in it. */
  turnEnding(crons: readonly { id: string; recurring: boolean }[] | undefined): void {
    if (!crons) return;
    const listed = new Set(crons.map((c) => c.id));
    const known = new Set(this.prompts.map((p) => p.id));
    // A wakeup is listed under an id its tool never gave.
    const wakeupListed = crons.some((c) => !c.recurring && !known.has(c.id));
    this.drop((p) => !p.saved && !(p.id === WAKEUP_ID ? wakeupListed : listed.has(p.id)));
    for (const { id, recurring } of crons) {
      if (recurring && !known.has(id)) this.prompts.push({ id, recurring: true });
    }
  }

  private drop(gone: (prompt: ScheduledPrompt) => boolean): void {
    this.prompts = this.prompts.filter((p) => !gone(p));
  }

  /** The list, when it changed since it was last taken. */
  takeChange(): ScheduledPrompt[] | null {
    const now = JSON.stringify(this.prompts);
    if (now === this.reported) return null;
    this.reported = now;
    return [...this.prompts];
  }
}
