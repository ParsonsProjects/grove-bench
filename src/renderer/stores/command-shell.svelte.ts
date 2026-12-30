import type { TerminalShell } from '../../shared/types.js';
import { settingsStore } from './settings.svelte.js';

/** The shell that commands to copy are written for: the one picked on a
 *  command, else the Terminal shell setting's if this PC has it, else
 *  Command Prompt. Shared, so picking one changes every command. */
class CommandShellStore {
  private found = $state.raw<TerminalShell[]>([]);
  private picked = $state<TerminalShell | null>(null);
  private loading = false;

  /** The shells on this PC. */
  available = $derived<TerminalShell[]>(['cmd', ...this.found.filter((s) => s !== 'cmd')]);

  current = $derived.by<TerminalShell>(() => {
    const wanted = this.picked ?? settingsStore.current.terminalShell;
    return this.available.includes(wanted) ? wanted : 'cmd';
  });

  /** null goes back to the setting's. */
  pick(shell: TerminalShell | null) {
    this.picked = shell;
  }

  /** Look for the shells, again each time a command shows: one may have been
   *  installed since. */
  async load() {
    if (this.loading) return;
    this.loading = true;
    try {
      this.found = await window.groveBench.terminalShells();
    } catch {
      /* Command Prompt's commands show */
    } finally {
      this.loading = false;
    }
  }
}

export const commandShell = new CommandShellStore();
