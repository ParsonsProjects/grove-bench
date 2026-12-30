import { store } from '../stores/sessions.svelte.js';
import { threadActionsStore } from '../stores/threadActions.svelte.js';
import type { HistoryStep } from '../stores/threadHistory.svelte.js';

/** Alt+Left (-1) and Alt+Right (1): back or forward to a thread, and into its
 *  message box, wherever the keyboard was. */
export function goInHistory(step: HistoryStep): void {
  const id = store.stepInHistory(step);
  if (id !== null) threadActionsStore.open(id);
}
