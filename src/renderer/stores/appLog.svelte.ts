/** Whether the App log dialog is open. */
class AppLogStore {
  open = $state(false);

  show(): void { this.open = true; }
  hide(): void { this.open = false; }
}

export const appLogStore = new AppLogStore();
