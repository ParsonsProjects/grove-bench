import type { InstalledPlugin, AvailablePlugin, PluginPlace } from '../../shared/types.js';
import { errorMessage } from '../../shared/error-message.js';

/** What a plugin's button is doing. */
export type PluginAction = 'install' | 'uninstall' | 'enable' | 'disable';

/** One installed copy of a plugin, which can be in several places. */
export function installedKey({ id, scope, projectPath }: InstalledPlugin): string {
  return JSON.stringify([id, scope, projectPath]);
}

/** What to send of where one is. */
const placeOf = ({ scope, projectPath }: InstalledPlugin): PluginPlace => ({ scope, ...(projectPath ? { projectPath } : {}) });

class PluginStore {
  installed = $state<InstalledPlugin[]>([]);
  available = $state<AvailablePlugin[]>([]);
  loading = $state(false);
  /** Why the list couldn't be read. */
  error = $state<string | null>(null);
  /** The action running now: one at a time. `key`: installedKey, or the id of
   *  one being installed. */
  running = $state<{ key: string; action: PluginAction } | null>(null);
  /** The last action, when it failed. */
  failed = $state<{ key: string; message: string } | null>(null);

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

  uninstall(plugin: InstalledPlugin) {
    return this.run(installedKey(plugin), 'uninstall', () => window.groveBench.pluginUninstall(plugin.id, placeOf(plugin)));
  }

  enable(plugin: InstalledPlugin) {
    return this.run(installedKey(plugin), 'enable', () => window.groveBench.pluginEnable(plugin.id, placeOf(plugin)));
  }

  disable(plugin: InstalledPlugin) {
    return this.run(installedKey(plugin), 'disable', () => window.groveBench.pluginDisable(plugin.id, placeOf(plugin)));
  }

  private async run(key: string, action: PluginAction, call: () => Promise<unknown>) {
    this.running = { key, action };
    this.failed = null;
    try {
      await call();
      await this.refresh();
    } catch (e) {
      this.failed = { key, message: errorMessage(e) };
    } finally {
      this.running = null;
    }
  }

  isInstalled(pluginId: string): boolean {
    return this.installed.some((p) => p.id === pluginId);
  }
}

export const pluginStore = new PluginStore();
