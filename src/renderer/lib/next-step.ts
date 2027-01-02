import type { ShipAction } from './ship-track.js';
import { openPanel } from './open-panel.js';
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { linkedStore } from '../stores/linked.svelte.js';
import { parseCheckoutId } from '../../shared/checkout-id.js';

/** Each opens the Branch tab, where the step itself is one press. Those
 *  missing need nothing from you, or are what Done is for. */
const STEP: Partial<Record<ShipAction, string>> = {
  'push-base': 'Push the base branch…',
  'push': 'Push…',
  'retry-push': 'Push again…',
  'create-pr': 'Create a pull request…',
  'fix-ci': 'Fix the checks…',
  'address-reviews': 'Answer the review…',
  'open-pr': 'Sort out the pull request…',
  'resolve-conflicts': 'Resolve the conflicts…',
  'catch-up': 'Catch up with GitHub…',
  'merge': 'Merge…',
  'mark-ready': 'Mark ready for review…',
  'update-branch': 'Update the branch…',
};

export interface NextStep {
  /** The linked project it is in, or null for the thread's own. */
  linkedRepo: string | null;
  text: string;
  headline?: string;
}

/** The first of the thread's projects with a step to take, its own first
 *  (lib/ship-track.ts). None while the Branch tab, which says it, is open. */
export function nextBranchStep(sessionId: string): NextStep | null {
  const session = store.sessions.find((s) => s.id === sessionId);
  if (session?.noGit || messageStore.getActiveTab(sessionId) === 'pr') return null;
  for (const id of prStore.checkouts(sessionId)) {
    const track = prStore.branchShip(id).track;
    const text = track.actionable && track.next?.action ? STEP[track.next.action] : undefined;
    if (!text) continue;
    const { linkedRepo } = parseCheckoutId(id);
    const project = linkedRepo ? store.nameInThread(sessionId, linkedRepo) : null;
    return { linkedRepo, text: project ? `${project}: ${text}` : text, headline: track.next?.headline };
  }
  return null;
}

/** The Branch tab, on the project the step is in. */
export function openNextStep(sessionId: string, step: NextStep): void {
  linkedStore.show(sessionId, step.linkedRepo);
  openPanel(sessionId, 'pr');
}
