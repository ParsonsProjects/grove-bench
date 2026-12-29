import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { createRawSnippet, type ComponentProps } from 'svelte';
import DropdownMenu from './DropdownMenu.svelte';

const children = createRawSnippet(() => ({ render: () => '<span>v</span>' }));

type Item = ComponentProps<typeof DropdownMenu>['items'][number];

function open(items: Partial<Item>[]) {
  render(DropdownMenu, {
    label: 'More', children,
    items: items.map((item, i) => ({ label: `Row ${i}`, onclick: vi.fn(), ...item })),
  });
  return fireEvent.click(trigger());
}
const trigger = () => screen.getByRole('button', { name: 'More' });
const row = (n: number) => screen.getByText(`Row ${n}`).closest('button')!;
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

afterEach(cleanup);

describe('DropdownMenu', () => {
  it('opens with the keyboard on its first row, or on the current choice', async () => {
    await open([{ disabled: true }, {}, {}]);
    expect(row(1)).toHaveFocus();
    cleanup();
    await open([{ selected: false }, { selected: true }]);
    expect(row(1)).toHaveFocus();
  });

  it('moves with the arrows, Home and End, round the ends and past a row that is off', async () => {
    await open([{}, { disabled: true }, {}, {}]);
    await press('ArrowDown');
    expect(row(2)).toHaveFocus();
    await press('End');
    expect(row(3)).toHaveFocus();
    await press('ArrowDown');
    expect(row(0)).toHaveFocus();
    await press('ArrowUp');
    expect(row(3)).toHaveFocus();
    await press('Home');
    expect(row(0)).toHaveFocus();
  });

  it('gives the keyboard back to its button on Escape, on Tab and when a row is picked', async () => {
    const onclick = vi.fn();
    await open([{ onclick }]);
    // Marked as handled, so a popover around it stays open.
    expect(await press('Escape')).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger()).toHaveFocus();

    await fireEvent.click(trigger());
    // Left to the browser, which moves on from the button.
    expect(await press('Tab')).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger()).toHaveFocus();

    await fireEvent.click(trigger());
    await fireEvent.click(row(0));
    expect(onclick).toHaveBeenCalledOnce();
    expect(trigger()).toHaveFocus();
  });

  it('gives it back too when a scroll or a resize closes the list, but not on a click outside', async () => {
    await open([{}]);
    await fireEvent(window, new Event('resize'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger()).toHaveFocus();

    await fireEvent.click(trigger());
    const other = document.body.appendChild(document.createElement('button'));
    other.focus();
    await fireEvent.click(other);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(other).toHaveFocus();
    other.remove();
  });
});
