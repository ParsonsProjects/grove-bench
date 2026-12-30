import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import ContextMenu from './ContextMenu.svelte';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** Focus a new element, then open the menu from it: with the pointer, or
 *  from the keyboard. Said here, as jsdom's own :focus-visible goes by which
 *  tests ran before. */
function openFrom(el: HTMLElement, parent: HTMLElement = document.body, { byKey = false } = {}) {
  el.matches = (selector) => byKey && selector === ':focus-visible';
  parent.append(el);
  if (!parent.isConnected) document.body.append(parent);
  el.focus();
  const rename = vi.fn();
  const onclose = vi.fn();
  render(ContextMenu, {
    x: 0, y: 0, label: 'Thread actions', onclose,
    items: [{ label: 'Rename', action: rename }, { label: 'Fork', action: vi.fn(), disabled: true }, { label: 'Close', action: vi.fn() }],
  });
  return { rename, onclose, menu: screen.getByRole('menu', { name: 'Thread actions' }) };
}

describe('ContextMenu with a screen reader', () => {
  it('takes focus and names the item the arrow keys reach, past a disabled one', async () => {
    const { menu } = openFrom(document.createElement('button'));
    expect(menu).toHaveFocus();
    expect(menu).not.toHaveAttribute('aria-activedescendant');

    await fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(menu).toHaveAttribute('aria-activedescendant', screen.getByRole('menuitem', { name: 'Rename' }).id);
    await fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(menu).toHaveAttribute('aria-activedescendant', screen.getByRole('menuitem', { name: 'Close' }).id);
  });

  it('gives focus back on Escape, and before an item runs', async () => {
    const row = document.createElement('button');
    const first = openFrom(row);
    await fireEvent.keyDown(first.menu, { key: 'Escape' });
    expect(first.onclose).toHaveBeenCalled();
    expect(row).toHaveFocus();
    cleanup();

    const { menu, rename } = openFrom(row);
    // A dialog the item opens gives focus back to what had it then.
    rename.mockImplementation(() => expect(row).toHaveFocus());
    await fireEvent.keyDown(menu, { key: 'ArrowDown' });
    await fireEvent.keyDown(menu, { key: 'Enter' });
    expect(rename).toHaveBeenCalledOnce();
    expect(rename.mock.results[0].type).toBe('return');
  });

  it('leaves focus in a text box, where typing carries on, and in a dialog', () => {
    const box = document.createElement('textarea');
    openFrom(box);
    expect(box).toHaveFocus();
    cleanup();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const button = document.createElement('button');
    openFrom(button, dialog);
    expect(button).toHaveFocus();
  });

  it("doesn't run its first item with the Enter still held from opening it", async () => {
    // In a dialog the button keeps focus, so the app's own guard can't tell.
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const button = document.createElement('button');
    const { rename, onclose } = openFrom(button, dialog, { byKey: true });
    await fireEvent.keyDown(button, { key: 'Enter', repeat: true });
    expect(rename).not.toHaveBeenCalled();
    expect(onclose).not.toHaveBeenCalled();
    await fireEvent.keyDown(button, { key: 'Enter' });
    expect(rename).toHaveBeenCalledOnce();
  });

  it('starts on the first item when opened from the keyboard, and Home, End and Space work in it', async () => {
    const row = document.createElement('button');
    const { menu, rename, onclose } = openFrom(row, document.body, { byKey: true });
    const on = (name: string) => expect(menu).toHaveAttribute('aria-activedescendant', screen.getByRole('menuitem', { name }).id);
    await tick();
    on('Rename');
    await fireEvent.keyDown(menu, { key: 'End' });
    on('Close');
    await fireEvent.keyDown(menu, { key: 'Home' });
    on('Rename');
    await fireEvent.keyDown(menu, { key: ' ' });
    expect(rename).toHaveBeenCalledOnce();
    expect(onclose).toHaveBeenCalledOnce();
    expect(row).toHaveFocus();
  });

  it('leaves Space, Home and End to a text box it opened over', async () => {
    for (const key of [' ', 'Home', 'End']) {
      const box = document.createElement('textarea');
      const { rename, onclose } = openFrom(box);
      await fireEvent.keyDown(box, { key: 'ArrowDown' });
      // Not prevented, so it still types or moves the caret.
      expect(await fireEvent.keyDown(box, { key })).toBe(true);
      expect(rename).not.toHaveBeenCalled();
      expect(onclose).toHaveBeenCalledOnce();
      cleanup();
    }
  });
});
