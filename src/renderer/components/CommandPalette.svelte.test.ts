import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { flushSync } from 'svelte';

import CommandPalette from './CommandPalette.svelte';
import PromptEditor from './PromptEditor.svelte';
import { commandPaletteStore } from '../stores/commandPalette.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import type { Command } from '../lib/commands.js';

// A list that changes as the app's does, in place of the app's own.
let list = $state.raw<Command[]>([]);
vi.mock('../lib/app-commands.js', () => ({ allCommands: () => list }));

const command = (id: string, label: string, more: Partial<Command> = {}): Command => ({ id, label, group: 'App', run: vi.fn(), ...more });

let commands: Record<'help' | 'push' | 'remove' | 'plan' | 'rename', Command>;

beforeEach(() => {
  commands = {
    help: command('help', 'Help', { shortcut: 'F1' }),
    push: command('push', 'Push', { group: 'Git', project: 'api' }),
    remove: command('delete', 'Delete thread…', { group: 'This thread', keywords: 'remove', destructive: true }),
    plan: command('plan', 'Mode: Plan', { group: 'Agent', current: true }),
    rename: command('rename', 'Rename thread…', { group: 'This thread' }),
  };
  list = [commands.help, commands.push, commands.rename, commands.remove, commands.plan];
  commandPaletteStore.recent = [];
});

afterEach(() => {
  cleanup();
  store.clearError();
  store.sessions = [];
  store.activeSessionId = null;
  store.messageBoxFocus = null;
});

/** The palette, gone once it closes, as App has it. */
function open() {
  const onclose = vi.fn(() => unmount());
  const { unmount } = render(CommandPalette, { onclose });
  return { onclose, box: screen.getByRole('combobox', { name: 'Search commands' }) };
}
const options = () => screen.queryAllByRole('option');
const label = (el?: Element | null) => el?.querySelector('span')?.textContent?.trim();
/** The highlighted row, which the box must name too. */
function at() {
  const row = options().find((o) => o.getAttribute('aria-selected') === 'true');
  expect(screen.getByRole('combobox').getAttribute('aria-activedescendant')).toBe(row?.id ?? null);
  return label(row);
}
const type = (box: HTMLElement, value: string) => fireEvent.input(box, { target: { value } });
/** Long enough for a command to have run. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('CommandPalette: the list', () => {
  it('shows every command by group, the recent ones first and once', () => {
    commandPaletteStore.recent = ['gone', 'help'];
    open();
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Recent', 'This thread', 'Agent', 'Git']);
    expect(options().map(label)).toEqual(['Help', 'Rename thread…', 'Delete thread…', 'Mode: Plan', 'Push']);
    expect(screen.getByText('F1').tagName).toBe('KBD');
    expect(options()[3]).toHaveTextContent('current');
    expect(options()[4]).toHaveTextContent('api');
  });

  it('shows at most five recent commands', () => {
    const many = Array.from({ length: 8 }, (_, i) => command(`c${i}`, `Command ${i}`));
    list = many;
    commandPaletteStore.recent = many.map((c) => c.id);
    open();
    expect(screen.getByRole('group', { name: 'Recent' }).querySelectorAll('[role="option"]')).toHaveLength(5);
  });

  it('shows the matches alone once something is typed, and says when there are none', async () => {
    const { box } = open();
    await type(box, 'pus');
    expect(options().map(label)).toEqual(['Push']);
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.getByText('Pus', { selector: 'mark' })).toBeInTheDocument();
    await type(box, 'zebra');
    expect(options()).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent('No matches found');
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(box).toBeInTheDocument();
  });
});

describe('CommandPalette: the highlighted row', () => {
  it('moves with the arrows, Home, End and the page keys', async () => {
    list = Array.from({ length: 30 }, (_, i) => command(`c${i}`, `c${i}`));
    const { box } = open();
    await settle();
    expect(at()).toBe('c0');
    for (const [key, row] of [['ArrowDown', 'c1'], ['PageDown', 'c11'], ['End', 'c29'], ['ArrowDown', 'c29'], ['PageUp', 'c19'], ['ArrowUp', 'c18'], ['Home', 'c0'], ['ArrowUp', 'c0']]) {
      await fireEvent.keyDown(box, { key });
      expect([key, at()]).toEqual([key, row]);
    }
    // Shift+Home selects what was typed, and Tab stays.
    expect(await fireEvent.keyDown(box, { key: 'Home', shiftKey: true })).toBe(true);
    expect(await fireEvent.keyDown(box, { key: 'Tab' })).toBe(false);
  });

  it('goes back to the first match when the query changes', async () => {
    const { box } = open();
    await fireEvent.keyDown(box, { key: 'End' });
    await type(box, 'thread');
    expect(at()).toBe('Rename thread…');
  });

  it('stays on its command when the list changes', async () => {
    const { box } = open();
    for (const key of ['End', 'ArrowUp']) await fireEvent.keyDown(box, { key });
    expect(at()).toBe('Push');
    list = [command('new', 'Merge', { group: 'Git' }), ...list];
    flushSync();
    expect(at()).toBe('Push');
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(commands.push.run).toHaveBeenCalledTimes(1));
  });

  it('is on nothing once its command goes, so Enter runs no other, and the arrows go on from there', async () => {
    const { box, onclose } = open();
    for (let i = 0; i < 2; i++) await fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(at()).toBe('Mode: Plan');
    list = list.filter((c) => c.id !== 'plan');
    flushSync();
    expect(at()).toBeUndefined();
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(onclose).not.toHaveBeenCalled();
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(at()).toBe('Push');
  });

  it('does not start on a destructive command its label was not typed for', async () => {
    const { box, onclose } = open();
    await type(box, 'remove');
    expect(options().map(label)).toEqual(['Delete thread…']);
    expect(at()).toBeUndefined();
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(onclose).not.toHaveBeenCalled();
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(at()).toBe('Delete thread…');
    await type(box, 'del');
    expect(at()).toBe('Delete thread…');
  });

  it('does not run Done again on Enter for being the last one run', async () => {
    const done = command('done', 'Done', { group: 'This thread', careful: true });
    list = [...list, done];
    commandPaletteStore.recent = ['done', 'help'];
    const { box } = open();
    expect(label(options()[0])).toBe('Done');
    expect(at()).toBeUndefined();
    await fireEvent.keyDown(box, { key: 'Enter' });
    await settle();
    expect(done.run).not.toHaveBeenCalled();
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(at()).toBe('Done');
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(done.run).toHaveBeenCalledTimes(1));
  });

  it('takes the row a pointer moves over, but not one scrolled under it', async () => {
    open();
    const row = options()[1];
    const move = (movementX: number) => fireEvent(row, new MouseEvent('mousemove', { bubbles: true, movementX }));
    await move(0);
    expect(at()).toBe('Rename thread…');
    await move(3);
    expect(at()).toBe('Delete thread…');
  });
});

describe('CommandPalette: running a command', () => {
  let before: HTMLButtonElement;
  beforeEach(() => {
    before = document.createElement('button');
    document.body.append(before);
    before.focus();
  });
  afterEach(() => before.remove());

  it('closes and gives the keyboard back before the command runs', async () => {
    let had: unknown;
    vi.mocked(commands.push.run).mockImplementation(() => { had = [document.activeElement, screen.queryByRole('dialog')]; });
    const { box } = open();
    expect(box).toHaveFocus();
    await type(box, 'push');
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(commands.push.run).toHaveBeenCalledTimes(1));
    expect(had).toEqual([before, null]);
    expect(commandPaletteStore.recent).toEqual(['push']);
  });

  it("gives it to the thread's message box when what had it is gone, before the command runs", async () => {
    store.sessions = [{ id: 's1', branch: 'a', repoPath: '/repo', status: 'running' }] as typeof store.sessions;
    store.activeSessionId = 's1';
    render(PromptEditor, { sessionId: 's1' });
    let had: Element | null = null;
    vi.mocked(commands.push.run).mockImplementation(() => { had = document.activeElement; });
    const { box } = open();
    before.remove();
    await type(box, 'push');
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(commands.push.run).toHaveBeenCalled());
    expect(had).toBe(screen.getByRole('textbox'));
  });

  it('gives the keyboard back on Escape and a click outside, and runs nothing', async () => {
    for (const close of [
      (box: HTMLElement) => fireEvent.keyDown(box, { key: 'Escape' }),
      () => fireEvent.mouseDown(screen.getByRole('dialog').parentElement!),
    ]) {
      const { box, onclose } = open();
      await close(box);
      expect(onclose).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(before).toHaveFocus());
    }
    expect(commandPaletteStore.recent).toEqual([]);
  });

  it('runs once for a click, a double-click or a held Enter', async () => {
    // Kept in the page, as if it were slow to go.
    const onclose = vi.fn();
    render(CommandPalette, { onclose });
    const row = options()[0];
    for (let i = 0; i < 2; i++) {
      await fireEvent.mouseDown(row);
      await fireEvent.mouseUp(row);
      await fireEvent.click(row);
    }
    await fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    await settle();
    expect(commands.rename.run).toHaveBeenCalledTimes(1);
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it("runs on a click with no button, as a screen reader's, and not on a right-click", async () => {
    open();
    await fireEvent.mouseDown(options()[0], { button: 2 });
    await settle();
    expect(commands.rename.run).not.toHaveBeenCalled();
    await fireEvent.click(options()[0]);
    await waitFor(() => expect(commands.rename.run).toHaveBeenCalledTimes(1));
  });

  it('shows the error of a command that fails', async () => {
    vi.mocked(commands.push.run).mockImplementation(() => { throw new Error('No remote'); });
    const { box } = open();
    await type(box, 'push');
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(store.error).toBe('No remote'));
  });
});
