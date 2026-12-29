import type { ControlDescriptor } from '../../shared/types.js';
import { CONTROL_IDS } from '../../shared/types.js';
import { matchesKey, modalOpen } from './keyboard-shortcuts.js';

const BY_LETTER: readonly (readonly [string, string])[] = [
  ['m', CONTROL_IDS.permissionMode],
  ['t', CONTROL_IDS.thinking],
  ['e', CONTROL_IDS.effort],
];

/** The control Alt+M, Alt+T or Alt+E steps through, or null for another key.
 *  Not behind a dialog: the mode decides what the agent may do without
 *  asking, and the user couldn't see it change. */
export function controlForKey(e: KeyboardEvent): string | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || modalOpen()) return null;
  return BY_LETTER.find(([letter]) => matchesKey(e, letter))?.[1] ?? null;
}

/** The control with this id, or the one that stands in for it (an ACP
 *  agent's effort). */
export function findControl(controls: readonly ControlDescriptor[], id: string): ControlDescriptor | undefined {
  return controls.find((c) => c.id === id) ?? controls.find((c) => c.role === id);
}

/** What a screen reader hears after one of the shortcuts: "Mode: Plan". */
export function controlSpoken(control: ControlDescriptor | undefined, value: string | undefined): string {
  if (!control) return '';
  const chosen = value ?? control.default;
  return `${control.label}: ${control.options.find((o) => o.value === chosen)?.label ?? chosen}`;
}
