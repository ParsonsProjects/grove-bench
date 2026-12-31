import type { CollapsedPanels, CollapsiblePanel } from '../../shared/types.js';
import { readSaved } from './saved-thread-state.svelte.js';

/**
 * Which sidebars are folded down to a thin rail: the main sidebar, the
 * Checkpoints tab's turn list, and each tab's file list. Also the sidebar's
 * Groups and Projects sections, folded down to their heading. One flag per
 * panel, shared by every conversation, saved in app state so it survives a
 * restart.
 */
class PanelStore {
  collapsed = $state<CollapsedPanels>({});

  /** Loading the saved flags, or it failed: nothing is saved, as the flags
   *  here would replace all of them. */
  private notRead = false;

  async load(retryMs?: number) {
    this.notRead = true;
    const saved = await readSaved('collapsed panels', () => window.groveBench.getCollapsedPanels(), retryMs);
    if (!saved) return;
    this.notRead = false;
    // A toggle made while loading wins over the saved value.
    const toggled = Object.keys(this.collapsed).length > 0;
    this.collapsed = { ...saved, ...this.collapsed };
    if (toggled) this.save();
  }

  isCollapsed(panel: CollapsiblePanel): boolean {
    return this.collapsed[panel] ?? false;
  }

  toggle(panel: CollapsiblePanel) {
    this.collapsed = { ...this.collapsed, [panel]: !this.isCollapsed(panel) };
    this.save();
  }

  private save() {
    if (!this.notRead) window.groveBench.setCollapsedPanels($state.snapshot(this.collapsed));
  }
}

export const panelStore = new PanelStore();
