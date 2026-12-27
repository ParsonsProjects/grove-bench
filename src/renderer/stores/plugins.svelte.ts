import type { InstalledPlugin, AvailablePlugin } from '../../shared/types.js';
import { errorMessage } from '../../shared/error-message.js';

/** What a plugin's button is doing. */
export type PluginAction = 'install' | 'uninstall' | 'enable' | 'disable';

class PluginStore {
  installed = $state<InstalledPlugin[]>([]);
  available = $state<AvailablePlugin[]>([]);
  loading = $state(false);
  /** Why the list couldn't be read. */
  error = $state<string | null>(null);
  /** The action running now: one at a time. */
  running = $state<{ id: string; action: PluginAction } | null>(null);
  /** The last action, when it failed. */
  failed = $state<{ id: string; message: string } | null>(null);

  async refresh() {
    this.loading = true;
    this.error = null;
    this.failed = null;
    try {
      const result = await window.groveBench.pluginList();
      this.installed = result.installed;
      this.available = result.available;
    } catch (e) {
      this.error = errorMessage(e);
    } finally {
      this.loading = false;
    }
  }

  install(pluginId: string, scope = 'user') {
    return this.run(pluginId, 'install', () => window.groveBench.pluginInstall(pluginId, scope));
  }

  uninstall(pluginId: string) {
    return this.run(pluginId, 'uninstall', () => window.groveBench.pluginUninstall(pluginId));
  }

  enable(pluginId: string) {
    return this.run(pluginId, 'enable', () => window.groveBench.pluginEnable(pluginId));
  }

  disable(pluginId: string) {
    return this.run(pluginId, 'disable', () => window.groveBench.pluginDisable(pluginId));
  }

  private async run(id: string, action: PluginAction, call: () => Promise<unknown>) {
    this.running = { id, action };
    this.failed = null;
    try {
      await call();
      await this.refresh();
    } catch (e) {
      this.failed = { id, message: errorMessage(e) };
    } finally {
      this.running = null;
    }
  }

  isInstalled(pluginId: string): boolean {
    return this.installed.some((p) => p.id === pluginId);
  }
}

export const pluginStore = new PluginStore();
