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
    expect(menu.querySelectorAll('[data-highlighted]')).toHaveLength(1);
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveAttribute('data-highlighted');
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

describe('ContextMenu over what changes while it is open', () => {
  const item = (label: string, action = vi.fn()) => ({ label, action });
  const labels = () => screen.getAllByRole('menuitem').map((el) => el.textContent?.trim());

  it('keeps its items where they are, and runs the one that was pressed', async () => {
    const props = { x: 0, y: 0, label: 'Thread actions', onclose: vi.fn() };
    const [snooze, exported, close] = [item('Snooze…'), item('Export Thread…'), item('Close Thread')];
    const { rerender } = render(ContextMenu, { ...props, items: [snooze, exported, close] });
    await fireEvent.keyDown(window, { key: 'ArrowDown' });
    await fireEvent.keyDown(window, { key: 'ArrowDown' });

    // The thread asks something, so it can't be snoozed any more.
    await rerender({ items: [exported, close] });
    expect(labels()).toEqual(['Snooze…', 'Export Thread…', 'Close Thread']);
    await fireEvent.keyDown(window, { key: 'Enter' });
    expect(exported.action).toHaveBeenCalledOnce();
    expect(close.action).not.toHaveBeenCalled();
  });

  it('only closes on an item that no longer applies', async () => {
    const onclose = vi.fn();
    const [snooze, close] = [item('Snooze…'), item('Close Thread')];
    const { rerender } = render(ContextMenu, { x: 0, y: 0, onclose, items: [snooze, close] });
    await rerender({ items: [close] });
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Snooze…' }));
    expect(snooze.action).not.toHaveBeenCalled();
    expect(close.action).not.toHaveBeenCalled();
    expect(onclose).toHaveBeenCalledOnce();
  });

  it('does what an item said when the count in its label changed meanwhile', async () => {
    const [two, three] = [{ ...item('Close all 2 threads'), id: 'close-all' }, { ...item('Close all 3 threads'), id: 'close-all' }];
    const { rerender } = render(ContextMenu, { x: 0, y: 0, onclose: vi.fn(), items: [two] });
    await rerender({ items: [three] });
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Close all 2 threads' }));
    expect(two.action).toHaveBeenCalledOnce();
    expect(three.action).not.toHaveBeenCalled();
  });

  it('closes when nothing is left to act on', async () => {
    const onclose = vi.fn();
    const { rerender } = render(ContextMenu, { x: 0, y: 0, onclose, items: [item('Rename')] });
    expect(onclose).not.toHaveBeenCalled();
    await rerender({ items: [] });
    expect(onclose).toHaveBeenCalledOnce();
  });
});

it('stays in the window however much it lists: it scrolls to the item the arrow keys reach', async () => {
  const groups = Array.from({ length: 30 }, (_, i) => ({ label: `Add to Group ${i}`, action: vi.fn() }));
  render(ContextMenu, { x: 0, y: 0, onclose: vi.fn(), items: groups });
  const menu = screen.getByRole('menu');
  expect(menu).toHaveClass('max-h-[calc(100vh-8px)]', 'overflow-y-auto', 'max-w-80');
  const last = screen.getByRole('menuitem', { name: 'Add to Group 29' });
  last.scrollIntoView = vi.fn();
  await fireEvent.keyDown(window, { key: 'End' });
  expect(last.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

  // What scrolled under a pointer that lies still doesn't take the highlight.
  const under = screen.getByRole('menuitem', { name: 'Add to Group 20' });
  await fireEvent.mouseEnter(under);
  expect(menu).toHaveAttribute('aria-activedescendant', last.id);
  const moved = new MouseEvent('mouseenter');
  Object.defineProperty(moved, 'movementY', { value: 3 });
  await fireEvent(under, moved);
  expect(menu).toHaveAttribute('aria-activedescendant', under.id);
});
