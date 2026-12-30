import { focusMessageBox } from '../lib/return-focus.js';
import { store } from './sessions.svelte.js';
import { settingsStore } from './settings.svelte.js';

/** Whether the Usage dialog (all threads' cost, tokens and time) is open.
 *  Opened from the status bar's activity popup. */
class UsageReportStore {
  open = $state(false);
  /** The thread just opened from the report, until what held it has closed. */
  private goingTo: string | null = null;

  /** Open a thread from its row, closing what holds the report: the Usage
   *  dialog, or Settings. */
  openThread(id: string): void {
    // A second click while it fades out: no close would follow to clear goingTo.
    if (!this.open && !settingsStore.panelOpen) return;
    this.goingTo = id;
    store.activeSessionId = id;
    store.clearNeedsAttention(id);
    this.open = false;
    settingsStore.panelOpen = false;
  }

  /** For both dialogs' onCloseAutoFocus: the keyboard goes to the message box
   *  of the thread a row opened, not back to what had it before the dialog. */
  onCloseAutoFocus = (e: Event): void => {
    if (!this.goingTo) return;
    e.preventDefault();
    // The message box takes it only from nothing, and the row may still have
    // it: a dialog is drawn until it has faded out.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    focusMessageBox(this.goingTo);
    this.goingTo = null;
  };
}

export const usageReportStore = new UsageReportStore();
