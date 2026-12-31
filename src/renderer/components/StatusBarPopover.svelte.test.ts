import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/svelte';
import { createRawSnippet, tick } from 'svelte';
import StatusBarPopover from './StatusBarPopover.svelte';
import { store } from '../stores/sessions.svelte.js';

const trigger = createRawSnippet(() => ({ render: () => '<button>Open</button>' }));
const children = createRawSnippet(() => ({ render: () => '<div><button>Inside</button></div>' }));

function renderOpen() {
  render(StatusBarPopover, { open: true, trigger, children, testid: 'panel' });
  return screen.getByTestId('panel');
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.activeSessionId = null;
  store.messageBoxFocus = null;
});

describe('StatusBarPopover', () => {
  it('closes on a click outside, not on one inside', async () => {
    renderOpen();
    await fireEvent.click(screen.getByRole('button', { name: 'Inside' }));
    expect(screen.queryByTestId('panel')).not.toBeNull();

    await fireEvent.click(document.body);
    expect(screen.queryByTestId('panel')).toBeNull();
  });

  it('closes on Escape and gives focus back to the trigger', async () => {
    renderOpen();
    screen.getByRole('button', { name: 'Inside' }).focus();

    await fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.queryByTestId('panel')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open' }));
  });

  it('closes when another thread is opened, and leaves the keyboard to its message box', async () => {
    store.activeSessionId = 'a';
    renderOpen();
    await tick();
    screen.getByRole('button', { name: 'Inside' }).focus();
    store.activeSessionId = 'b';
    await waitFor(() => expect(store.messageBoxFocus).toBe('b'));
    expect(screen.queryByTestId('panel')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open' })).not.toHaveFocus();
  });

  it('stays when it is opened along with its thread', async () => {
    store.activeSessionId = 'a';
    const { rerender } = render(StatusBarPopover, { open: false, trigger, children, testid: 'panel' });
    await tick();
    store.activeSessionId = 'b';
    await rerender({ open: true });
    expect(screen.queryByTestId('panel')).not.toBeNull();
  });

  it('leaves Escape to a menu over it: one that handled the key first, or one still open inside', async () => {
    // Registered before the panel's own listener, as a menu's may be. On a
    // real key press the menu has already gone from the page by the time the
    // panel looks, so the mark is what it goes by.
    const menuFirst = (e: KeyboardEvent) => e.preventDefault();
    window.addEventListener('keydown', menuFirst, true);
    try {
      renderOpen();
      await fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('panel')).not.toBeNull();
    } finally {
      window.removeEventListener('keydown', menuFirst, true);
      cleanup();
    }

    const withMenu = createRawSnippet(() => ({ render: () => '<div role="menu"><button>Item</button></div>' }));
    render(StatusBarPopover, { open: true, trigger, children: withMenu, testid: 'panel' });
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('panel')).not.toBeNull();
  });

  it("leaves Escape alone while its pane is hidden, so the pane on screen gets it", async () => {
    // jsdom has no checkVisibility; a hidden pane's elements report false.
    Element.prototype.checkVisibility = () => false;
    renderOpen();
    const onScreen = vi.fn();
    window.addEventListener('keydown', onScreen);

    try {
      await fireEvent.keyDown(window, { key: 'Escape' });
    } finally {
      window.removeEventListener('keydown', onScreen);
      delete (Element.prototype as { checkVisibility?: unknown }).checkVisibility;
    }

    expect(screen.queryByTestId('panel')).not.toBeNull();
    expect(onScreen).toHaveBeenCalled();
  });

  it('lets Escape through to what has focus elsewhere, such as a dialog opened over it, and closes', async () => {
    renderOpen();
    const finder = document.createElement('input');
    document.body.appendChild(finder);
    finder.focus();
    const finderGotIt = vi.fn();
    finder.addEventListener('keydown', finderGotIt);

    await fireEvent.keyDown(finder, { key: 'Escape' });

    expect(finderGotIt).toHaveBeenCalled();
    expect(document.activeElement).toBe(finder);
    expect(screen.queryByTestId('panel')).toBeNull();
    finder.remove();
  });

  it("draws the kit's popover box, or none when what is inside draws its own", () => {
    render(StatusBarPopover, { open: true, trigger, children, testid: 'boxed', panelClass: 'w-96' });
    render(StatusBarPopover, { open: true, trigger, children, testid: 'list', surface: 'list' });
    render(StatusBarPopover, { open: true, trigger, children, testid: 'bare', surface: 'none', panelClass: '' });

    expect(screen.getByTestId('boxed')).toHaveClass('bg-popover', 'border-border', 'shadow-xl', 'p-3', 'w-96');
    expect(screen.getByTestId('boxed')).not.toHaveClass('w-80');
    expect(screen.getByTestId('list')).toHaveClass('bg-popover', 'py-1', 'w-80');
    expect(screen.getByTestId('bare')).not.toHaveClass('bg-popover');
  });

  it('stays inside a small window and scrolls, or leaves that to a box drawn inside', () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(400);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 184, bottom: 507, left: 20, right: 300 } as DOMRect);
    render(StatusBarPopover, { open: true, trigger, children, testid: 'boxed', side: 'below' });
    render(StatusBarPopover, { open: true, trigger, children, testid: 'bare', side: 'below', surface: 'none' });

    expect(screen.getByTestId('boxed')).toHaveStyle({ maxHeight: '208px' });
    expect(screen.getByTestId('boxed')).toHaveClass('overflow-y-auto');
    // A flex column, so what is inside shrinks to it and scrolls itself.
    expect(screen.getByTestId('bare')).toHaveStyle({ maxHeight: '208px' });
    expect(screen.getByTestId('bare')).toHaveClass('flex', 'flex-col');
  });

  it('slides in when asked to', async () => {
    const realAnimate = Element.prototype.animate;
    const animate = vi.fn(() => ({ onfinish: null, cancel() {}, currentTime: 0 }) as unknown as Animation);
    Element.prototype.animate = animate;
    try {
      const { rerender } = render(StatusBarPopover, { open: false, animate: true, trigger, children });
      await rerender({ open: true, animate: true, trigger, children });
      expect(animate).toHaveBeenCalled();
    } finally {
      Element.prototype.animate = realAnimate;
    }
  });

  it('gives the keyboard back to the trigger when a choice inside closes it', async () => {
    const { rerender } = render(StatusBarPopover, { open: true, trigger, children });
    screen.getByRole('button', { name: 'Inside' }).focus();
    await rerender({ open: false });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus());
  });

  it('leaves the keyboard with what the choice opened', async () => {
    const box = document.body.appendChild(document.createElement('input'));
    const { rerender } = render(StatusBarPopover, { open: true, trigger, children });
    screen.getByRole('button', { name: 'Inside' }).focus();
    await rerender({ open: false });
    box.focus();
    await new Promise((r) => setTimeout(r, 0));
    expect(box).toHaveFocus();
    box.remove();
  });

  it('closes when the keyboard moves out of it, but not into a menu drawn over it, nor when nothing has it', async () => {
    renderOpen();
    const inside = screen.getByRole('button', { name: 'Inside' });
    const menu = document.body.appendChild(document.createElement('div'));
    menu.setAttribute('role', 'menu');
    menu.tabIndex = -1;
    const outside = document.body.appendChild(document.createElement('button'));

    inside.focus();
    inside.blur();
    await tick();
    expect(screen.queryByTestId('panel')).not.toBeNull();

    inside.focus();
    menu.focus();
    await tick();
    expect(screen.queryByTestId('panel')).not.toBeNull();

    inside.focus();
    outside.focus();
    await tick();
    expect(screen.queryByTestId('panel')).toBeNull();
    expect(outside).toHaveFocus();
    menu.remove();
    outside.remove();
  });

  it('leaves Escape to a text box with its list of choices showing', async () => {
    const combo = createRawSnippet(() => ({ render: () => '<input role="combobox" aria-expanded="true" aria-controls="x" />' }));
    render(StatusBarPopover, { open: true, trigger, children: combo, testid: 'panel' });
    const box = screen.getByRole('combobox');
    box.focus();
    await fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByTestId('panel')).not.toBeNull();
    box.setAttribute('aria-expanded', 'false');
    await fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByTestId('panel')).toBeNull();
  });
});
