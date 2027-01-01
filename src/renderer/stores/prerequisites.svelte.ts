import { store } from './sessions.svelte.js';
import { errorMessage } from '../../shared/error-message.js';
import type { PrerequisiteStatus } from '../../shared/types.js';

/**
 * Git and agent checks, run in the background. Nothing here blocks the app:
 * the last known result shows at launch and a fresh check replaces it when it
 * lands. Git gates only git-backed features; agent credentials are asked for
 * when the user starts a conversation. Results go in `store.prerequisites`,
 * which the sidebar and status bar already read.
 */
class PrerequisitesStore {
  /** Checks running: a git + agent check, or one agent's sign-in check. */
  private running = $state(0);

  /** A git + agent check or a sign-in check is running. */
  get checking(): boolean {
    return this.running > 0;
  }

  private inFlight: Promise<string | null> | null = null;

  /** Numbers each request when it starts, and each change (a key saved or
   *  removed, a sign-in checked) when its answer lands. A check that started
   *  before the latest change landed may have read the state from before it,
   *  so its answer is dropped: the change's own answer is newer. */
  private sequence = 0;
  private lastChange = 0;

  /** Show the last known result straight away, then re-check. */
  async init(): Promise<void> {
    try {
      const cached = await window.groveBench.getCachedPrerequisites();
      if (cached && !store.prerequisites) store.prerequisites = cached;
    } catch { /* no cache: the check below fills it */ }
    await this.refresh();
    this.refreshGh();
  }

  /** Re-run the git + agent check. Concurrent calls share one run. Resolves
   *  with why the check couldn't run, or null when it did. */
  refresh(): Promise<string | null> {
    this.inFlight ??= this.run().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  /** Save an API key for one agent. Throws a user-facing message. */
  async saveApiKey(adapterId: string, key: string): Promise<void> {
    try {
      this.applyChange(await window.groveBench.setApiKey(adapterId, key));
    } catch (err) {
      throw new Error(errorMessage(err), { cause: err });
    }
  }

  /** Start the agent briefly to find out whether it is signed in. */
  async checkSignIn(adapterId: string): Promise<void> {
    this.running++;
    try {
      this.applyChange(await window.groveBench.checkAgentSignIn(adapterId));
    } catch (err) {
      throw new Error(errorMessage(err), { cause: err });
    } finally {
      this.running--;
    }
  }

  async clearApiKey(adapterId: string, accountRemoved = false): Promise<void> {
    try {
      this.applyChange(await window.groveBench.clearApiKey(adapterId, accountRemoved));
    } catch (err) {
      throw new Error(errorMessage(err), { cause: err });
    }
  }

  private async run(): Promise<string | null> {
    const started = ++this.sequence;
    this.running++;
    try {
      const status = await window.groveBench.checkPrerequisites();
      if (started > this.lastChange) this.apply(status);
      return null;
    } catch (err) {
      // Keep the last known result. Callers show a Re-check button.
      console.error('Prerequisite check failed:', err);
      return errorMessage(err);
    } finally {
      this.running--;
    }
  }

  private applyChange(status: PrerequisiteStatus): void {
    this.lastChange = ++this.sequence;
    this.apply(status);
  }

  /** The core check doesn't run gh, so keep the gh status we already have. */
  private apply(status: PrerequisiteStatus): void {
    store.prerequisites = { ...status, gh: status.gh ?? store.prerequisites?.gh };
  }

  private checkingGh = false;

  /** The GitHub CLI check can hit the network and only enables PR features,
   *  so it runs after the core check, and again only where its absence shows
   *  (PrCheckout), as it may have been installed since. */
  refreshGh(): void {
    if (this.checkingGh) return;
    this.checkingGh = true;
    window.groveBench.checkGhPrerequisite().then((gh) => {
      if (store.prerequisites) store.prerequisites = { ...store.prerequisites, gh };
    }).catch(() => { /* PR features simply stay disabled */ })
      .finally(() => { this.checkingGh = false; });
  }
}

export const prerequisitesStore = new PrerequisitesStore();
