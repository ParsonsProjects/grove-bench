import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, cleanup, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';

// The default export is a factory in this environment; build a real
// sanitizer on jsdom's window rather than stubbing it out.
vi.mock('dompurify', async () => {
  const actual = await vi.importActual<{ default: (w: Window) => unknown }>('dompurify');
  return { default: actual.default(window) };
});

import SideDock from './SideDock.svelte';
// SideDock loads it on first use; loaded here, that import resolves at once.
import './SubagentPanel.svelte';
import './FollowUpsDrawer.svelte';
import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
import { subagentPanelStore } from '../stores/subagentPanel.svelte.js';
import { bookmarkStore } from '../stores/bookmarks.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { dockStore, DOCK_MIN_WIDTH, DOCK_THREAD_MIN_WIDTH } from '../stores/dock.svelte.js';

const SID = 'dock-session';

const agentCall: ChatMessage = {
  kind: 'tool_call', id: 'm1', toolName: 'Agent', toolUseId: 'tu-agent', uuid: 'a1', pending: false,
  toolInput: { description: 'Find what fires the burst', subagent_type: 'Explore', prompt: 'Look for the scheduler' },
  result: 'The burst comes from the 11:00 cron job.',
};

const pressEsc = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

beforeEach(() => {
  store.activeSessionId = SID;
  messageStore.messagesBySession = { [SID]: [agentCall] };
  messageStore.setHistoryLoaded(SID, true);
  bookmarkStore.list = [];
  dockStore.widths = {};
});

afterEach(() => {
  cleanup();
  markdownPreviewStore.close();
  subagentPanelStore.close();
  bookmarkStore.toggleDrawer(false);
  followUpsStore.toggleDrawer(false);
});

describe('SideDock', () => {
  it('shows nothing while no panel is open', () => {
    const { container } = render(SideDock, { sessionId: SID, shared: true });
    expect(container.querySelector('[data-dock]')).toBeNull();
  });

  it('docks the Focus panel in the thread it was opened from only', async () => {
    const here = render(SideDock, { sessionId: SID });
    const other = render(SideDock, { sessionId: 'other' });
    markdownPreviewStore.show('# Plan', 'PLAN.md', SID);
    await tick();
    expect(within(here.container).getByRole('complementary', { name: 'Focus panel' })).toHaveTextContent('PLAN.md');
    expect(within(other.container).queryByRole('complementary', { name: 'Focus panel' })).toBeNull();
  });

  it('docks an attached file beside the thread it was clicked in', async () => {
    const { container } = render(SideDock, { sessionId: SID });
    // No sessionId: an attached file isn't read from the worktree.
    markdownPreviewStore.show('# Notes', 'notes.md', undefined, '', SID);
    await tick();
    expect(within(container).getByRole('complementary', { name: 'Focus panel' })).toBeInTheDocument();
  });

  it('shows the panel opened last, and the one under it again once that closes', async () => {
    const { container } = render(SideDock, { sessionId: SID });
    subagentPanelStore.show(SID, 'tu-agent');
    const subagent = await screen.findByRole('complementary', { name: 'Subagent thread' });
    expect(container.querySelector('[data-dock]')).toHaveAttribute('data-dock', 'subagent');

    // A file opened from the subagent's thread covers it, which stays mounted.
    markdownPreviewStore.show('report', 'Agent response', SID);
    await tick();
    expect(container.querySelector('[data-dock]')).toHaveAttribute('data-dock', 'focus');
    expect(subagent.isConnected).toBe(true);
    expect(subagent.parentElement).toHaveClass('hidden');

    // Esc in the Focus panel closes it alone.
    pressEsc(screen.getByRole('complementary', { name: 'Focus panel' }));
    await tick();
    expect(markdownPreviewStore.open).toBe(false);
    expect(subagentPanelStore.open).toBe(true);
    expect(container.querySelector('[data-dock]')).toHaveAttribute('data-dock', 'subagent');
    expect(subagent.parentElement).not.toHaveClass('hidden');
  });

  it('leaves Esc in the message box to the box', async () => {
    render(SideDock, { sessionId: SID });
    markdownPreviewStore.show('# Plan', 'PLAN.md', SID);
    await tick();
    const box = document.body.appendChild(document.createElement('textarea'));
    pressEsc(box);
    expect(markdownPreviewStore.open).toBe(true);
    box.remove();
  });

  it('docks Bookmarks where it is told to, with or without a thread', async () => {
    const thread = render(SideDock, { sessionId: SID, shared: false });
    const landing = render(SideDock, { shared: true });
    bookmarkStore.toggleDrawer(true);
    await tick();
    expect(within(thread.container).queryByRole('complementary', { name: 'Bookmarks' })).toBeNull();
    const panel = within(landing.container).getByRole('complementary', { name: 'Bookmarks' });
    // Focused as it opens (Ctrl+B), so Esc closes it at once.
    expect(panel.contains(document.activeElement)).toBe(true);
    pressEsc(document.activeElement!);
    expect(bookmarkStore.drawerOpen).toBe(false);
  });

  it("is never wider than its thread's pane, so its close button stays in the window", async () => {
    // A 533px window with the sidebar open.
    const { container, rerender } = render(SideDock, { sessionId: SID, shared: true, room: 213 });
    followUpsStore.toggleDrawer(true);
    await tick();
    const dock = container.querySelector<HTMLElement>('[data-dock]')!;
    expect(dock.style.width).toBe('213px');
    expect(dock.style.minWidth).toBe('');
    await rerender({ room: 500 });
    expect(dock.style.width).toBe(`${DOCK_MIN_WIDTH}px`);
    await rerender({ room: 960 });
    expect(dock.style.width).toBe('384px');
  });

  it('docks Follow-ups where Bookmarks docks, over Bookmarks when opened after it', async () => {
    const thread = render(SideDock, { sessionId: SID, shared: false });
    const landing = render(SideDock, { shared: true });
    bookmarkStore.toggleDrawer(true);
    followUpsStore.toggleDrawer(true);
    await tick();
    await tick();
    expect(within(thread.container).queryByRole('complementary', { name: 'Follow-ups' })).toBeNull();
    expect(landing.container.querySelector('[data-dock]')?.getAttribute('data-dock')).toBe('followups');
    expect(await within(landing.container).findByRole('complementary', { name: 'Follow-ups' })).toBeInTheDocument();
    followUpsStore.toggleDrawer(false);
    await tick();
    expect(landing.container.querySelector('[data-dock]')?.getAttribute('data-dock')).toBe('bookmarks');
  });

  it('brings a covered Bookmarks back over what covers it, with the keyboard', async () => {
    const { container } = render(SideDock, { shared: true });
    const top = () => container.querySelector('[data-dock]')?.getAttribute('data-dock');
    bookmarkStore.toggleDrawer(true);
    followUpsStore.toggleDrawer(true);
    await tick();
    expect(top()).toBe('followups');
    bookmarkStore.showDrawer();
    await tick();
    expect(top()).toBe('bookmarks');
    expect(within(container).getByRole('complementary', { name: 'Bookmarks' }).contains(document.activeElement)).toBe(true);
  });

  it('takes the keyboard for a new opening, not when it mounts again', async () => {
    const { rerender } = render(SideDock, { sessionId: SID });
    markdownPreviewStore.show('# Plan', 'PLAN.md', SID);
    await tick();
    const panel = () => screen.getByRole('complementary', { name: 'Focus panel' });
    expect(panel().contains(document.activeElement)).toBe(true);

    // Typing in the message box, while the panel mounts again (its thread's pane came back).
    const box = document.body.appendChild(document.createElement('textarea'));
    box.focus();
    await rerender({ sessionId: 'other' });
    await rerender({ sessionId: SID });
    expect(panel()).toBeInTheDocument();
    expect(document.activeElement).toBe(box);

    // Opened again: it takes the keyboard.
    markdownPreviewStore.show('# Other', 'OTHER.md', SID);
    await tick();
    expect(panel().contains(document.activeElement)).toBe(true);
    box.remove();
  });

  it('leaves the keyboard be when Bookmarks moves to the thread you switched to', async () => {
    const first = render(SideDock, { sessionId: SID, shared: true });
    bookmarkStore.toggleDrawer(true);
    await tick();
    expect(within(first.container).getByRole('complementary', { name: 'Bookmarks' }).contains(document.activeElement)).toBe(true);

    const box = document.body.appendChild(document.createElement('textarea'));
    box.focus();
    await first.rerender({ sessionId: SID, shared: false });
    const second = render(SideDock, { sessionId: 'other', shared: true });
    await tick();
    expect(within(second.container).getByRole('complementary', { name: 'Bookmarks' })).toBeInTheDocument();
    expect(document.activeElement).toBe(box);
    box.remove();
  });

  describe('resizing', () => {
    // A 1000px pane, the dock 500px wide.
    function layout(dock: HTMLElement) {
      vi.spyOn(dock.parentElement!, 'getBoundingClientRect').mockReturnValue({ width: 1000 } as DOMRect);
      vi.spyOn(dock, 'getBoundingClientRect').mockReturnValue({ width: 500 } as DOMRect);
    }
    const pointer = (target: EventTarget, type: string, clientX: number, buttons = 1) =>
      target.dispatchEvent(new MouseEvent(type, { clientX, buttons, bubbles: true, cancelable: true }));

    async function openDock() {
      const { container } = render(SideDock, { sessionId: SID });
      markdownPreviewStore.show('# Plan', 'PLAN.md', SID);
      await tick();
      const dock = container.querySelector<HTMLElement>('[data-dock]')!;
      layout(dock);
      return { dock, grip: screen.getByRole('separator', { name: 'Panel width' }) };
    }

    it('follows the drag, never narrower than its minimum nor leaving the thread less than its own', async () => {
      const { grip } = await openDock();
      pointer(grip, 'pointerdown', 500);
      pointer(window, 'pointermove', 400);
      expect(dockStore.widths.focus).toBe(600);
      pointer(window, 'pointermove', -1000);
      expect(dockStore.widths.focus).toBe(1000 - DOCK_THREAD_MIN_WIDTH);
      pointer(window, 'pointermove', 2000);
      expect(dockStore.widths.focus).toBe(DOCK_MIN_WIDTH);
      pointer(window, 'pointerup', 2000, 0);
      pointer(window, 'pointermove', 300);
      expect(dockStore.widths.focus).toBe(DOCK_MIN_WIDTH);
    });

    it('follows the arrow keys on the handle, within the same limits', async () => {
      const { grip } = await openDock();
      expect(grip).toHaveAttribute('tabindex', '0');
      await fireEvent.keyDown(grip, { key: 'ArrowLeft' });
      expect(dockStore.widths.focus).toBeGreaterThan(500);
      await fireEvent.keyDown(grip, { key: 'End' });
      expect(dockStore.widths.focus).toBe(1000 - DOCK_THREAD_MIN_WIDTH);
      await fireEvent.keyDown(grip, { key: 'Home' });
      expect(dockStore.widths.focus).toBe(DOCK_MIN_WIDTH);
    });

    it('stops when the button came up where the page couldn\'t hear it', async () => {
      const { grip } = await openDock();
      pointer(grip, 'pointerdown', 500);
      pointer(window, 'pointermove', 450);
      expect(dockStore.widths.focus).toBe(550);
      // Released over the Preview tab's page: no pointerup, the next move has no button held.
      pointer(window, 'pointermove', 300, 0);
      pointer(window, 'pointermove', 200, 0);
      expect(dockStore.widths.focus).toBe(550);
      expect(grip.className).not.toContain('bg-primary/40');
    });
  });

  it('never docks a thread\'s panels where there is no thread', async () => {
    const { container } = render(SideDock, { shared: true });
    markdownPreviewStore.show('# Plan', 'PLAN.md', SID);
    await tick();
    expect(container.querySelector('[data-dock]')).toBeNull();
  });
});
