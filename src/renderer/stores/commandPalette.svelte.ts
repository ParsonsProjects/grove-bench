/** The commands last run from the palette, by id, newest first. Kept in
 *  localStorage, so a restart keeps them. */
const RECENT_KEY = 'grove-bench:recent-commands';
/** More than the palette shows: some can't be run in every thread. */
const MAX_RECENT = 20;

function loadRecent(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    if (!Array.isArray(saved)) return [];
    return [...new Set(saved.filter((id): id is string => typeof id === 'string'))].slice(0, MAX_RECENT);
  } catch {
    return []; // storage unavailable or corrupt
  }
}

/** The command palette (Ctrl+K): whether it is open, and what was run from it. */
class CommandPaletteStore {
  open = $state(false);
  recent = $state.raw<readonly string[]>(loadRecent());

  ran(id: string): void {
    this.recent = [id, ...this.recent.filter((other) => other !== id)].slice(0, MAX_RECENT);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
    } catch { /* best-effort */ }
  }
}

export const commandPaletteStore = new CommandPaletteStore();
