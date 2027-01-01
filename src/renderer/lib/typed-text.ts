import { untrack } from 'svelte';
import { unsentStore } from '../stores/unsent.svelte.js';
import { saveText } from './saved-messages.js';

/**
 * What is typed in a thread's other boxes and not used yet: the commit
 * message, and the answers to its agent's open requests (by request id).
 * Kept in localStorage so that a reload or a crash doesn't lose it, a key
 * for each thread. The message box has its own (unsentStore).
 */
const PREFIX = 'grove-bench:typed:';
export const COMMIT_MESSAGE = 'commit-message';

type Typed = Record<string, unknown>;
const bySession = new Map<string, Typed>();

function typedIn(sessionId: string): Typed {
  let typed = bySession.get(sessionId);
  if (!typed) {
    typed = {};
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(PREFIX + sessionId) ?? '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) typed = { ...saved };
    } catch { /* storage is turned off, or the copy is damaged: nothing typed */ }
    bySession.set(sessionId, typed);
  }
  return typed;
}

/** False if it couldn't be saved. */
function write(sessionId: string, typed: Typed): boolean {
  if (Object.keys(typed).length > 0) return saveText(PREFIX + sessionId, JSON.stringify(typed));
  try {
    localStorage.removeItem(PREFIX + sessionId);
  } catch { /* storage is turned off */ }
  return true;
}

export function loadTyped(sessionId: string, box: string): unknown {
  return typedIn(sessionId)[box];
}

/** Save what a box holds now, null for nothing. `what` names it in the note
 *  that says there is no room for it. */
export function saveTyped(sessionId: string, box: string, value: object | string | null, what: string): void {
  const typed = typedIn(sessionId);
  if (value === null || value === '') {
    forgetTyped(sessionId, box);
    return;
  }
  if (JSON.stringify(typed[box]) === JSON.stringify(value)) return;
  typed[box] = value;
  if (!write(sessionId, typed)) untrack(() => unsentStore.say(sessionId, `There isn't room to save your ${what}, so it will be lost if Grove Bench closes.`, true));
}

/** Drop a box's copy: it was used, or what it answers is gone. */
export function forgetTyped(sessionId: string, box: string): void {
  const typed = typedIn(sessionId);
  if (!(box in typed)) return;
  delete typed[box];
  write(sessionId, typed);
}

/** Drop the answers to requests that ended, all but those `open` names. */
export function forgetAnswers(sessionId: string, open: ReadonlySet<string>): void {
  for (const box of Object.keys(typedIn(sessionId))) {
    if (box !== COMMIT_MESSAGE && !open.has(box)) forgetTyped(sessionId, box);
  }
}

/** Drop all of a deleted thread's. */
export function forgetAllTyped(sessionId: string): void {
  bySession.delete(sessionId);
  write(sessionId, {});
}
