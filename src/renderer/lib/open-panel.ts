import type { WorkspaceTab } from './keyboard-shortcuts.js';
import { messageStore } from '../stores/messages.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { checkpointStore } from '../stores/checkpoints.svelte.js';

/** Open one of the panels beside a thread from outside its pane, as its
 *  header does: read afresh, and over any other panel there. The pane moves
 *  the keyboard if what had it goes (WorkspacePane, followTab). */
export function openPanel(sessionId: string, tab: Exclude<WorkspaceTab, 'activity' | 'plan'>): void {
  messageStore.setActiveTab(sessionId, tab);
  if (tab === 'changes') void gitStatusStore.refresh(sessionId);
  if (tab === 'checkpoints') void checkpointStore.refresh(sessionId);
}
