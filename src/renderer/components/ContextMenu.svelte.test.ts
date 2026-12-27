import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';
import ContextMenu from './ContextMenu.svelte';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** Focus a new element, then open the menu from it. */
function openFrom(el: HTMLElement, parent: HTMLElement = document.body) {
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
});
