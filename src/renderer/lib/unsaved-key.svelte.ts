import { onDestroy } from 'svelte';
import { modalCount } from './keyboard-shortcuts.js';
import { helpStore } from '../stores/help.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';

/**
 * Tell the foot of Settings about a key that is typed but not saved. Settings
 * save as you make them, but a key only with its own button: on its way it is
 * sent to the server it is for, so it must never go there by itself. Only the
 * key's name leaves the field.
 *
 * Call it as the field's component is made. `ended` is for when a save ends,
 * which can be after the field has gone.
 */
export function noteUnsavedKey({ id, typed, saving }: {
  /** Which key: a field that comes back says it again under the same id. */
  id: () => string;
  /** What to call the key while one is typed, else null. */
  typed: () => string | null;
  saving: () => boolean;
}): { ended: (saved: boolean) => void } {
  const keys = settingsStore.unsavedKeys;
  let key: { id: string; name: string } | null = null;
  let gone = false;

  $effect(() => {
    const name = typed();
    key = name ? { id: id(), name } : null;
    if (key) keys.set(key.id, { name: key.name, lost: false });
    else keys.delete(id());
  });

  onDestroy(() => {
    gone = true;
    if (!key || saving()) return; // `ended` says how a save went
    // Another section was opened. With Settings itself closed, its foot is gone too.
    if (settingsStore.panelOpen) keys.set(key.id, { name: key.name, lost: true });
    else keys.delete(key.id);
  });

  return {
    ended(saved) {
      if (!gone || !key) return;
      if (saved) keys.delete(key.id);
      else keys.set(key.id, { name: key.name, lost: true });
    },
  };
}

/** Whether closing Settings would drop something typed: a key, a field that
 *  waits for its own button (`data-own-button`), or a dialog opened from it. */
export function typedInSettings(): boolean {
  return settingsStore.unsavedKeys.size > 0
    || modalCount() > (helpStore.open ? 2 : 1) // Settings and Help are dialogs too
    || [...document.querySelectorAll<HTMLInputElement>('[data-own-button]')].some((field) => field.value.trim() !== '');
}
