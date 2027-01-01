import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { tick } from 'svelte';
import { render, cleanup, waitFor, fireEvent } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import { terminalStore } from '../stores/terminal.svelte.js';
import type { PtySpawnResult } from '../../shared/types.js';
import type { ITerminalOptions } from '@xterm/xterm';

// xterm draws on a canvas jsdom doesn't have; the panel's states and its key
// handler are what's tested.
const xterm = vi.hoisted((): { selection: string; keys: ((e: KeyboardEvent) => boolean) | null; options: ITerminalOptions; focus: () => void; typed: (data: string) => void; written: string[]; reset: () => void } =>
  ({ selection: '', keys: null, options: {}, focus: vi.fn(), typed: () => {}, written: [], reset: vi.fn() }));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80; rows = 24; options = {};
    textarea: HTMLTextAreaElement | undefined;
    constructor(options: ITerminalOptions) { xterm.options = options; }
    focus() { xterm.focus(); }
    loadAddon() {} clear() {} dispose() {}
    reset() { xterm.reset(); }
    onData(handler: (data: string) => void) { xterm.typed = handler; }
    write(data: string, done?: () => void) {
      if (data) xterm.written.push(data);
      // A program that asked where the cursor is gets its answer as typed text.
      if (data.includes('\x1b[6n')) xterm.typed('\x1b[1;1R');
      done?.();
    }
    open(parent: HTMLElement) { this.textarea = parent.appendChild(document.createElement('textarea')); }
    attachCustomKeyEventHandler(handler: (e: KeyboardEvent) => boolean) { xterm.keys = handler; }
    hasSelection() { return xterm.selection !== ''; }
    getSelection() { return xterm.selection; }
    clearSelection() { xterm.selection = ''; }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

import TerminalPanel from './TerminalPanel.svelte';

const SID = 'terminal-panel';

afterEach(() => {
  cleanup();
  terminalStore.destroySession(SID);
  mockGroveBench.ptySpawn.mockReset();
  mockGroveBench.ptySpawn.mockResolvedValue({ ok: true });
  mockGroveBench.ptyIsAlive.mockReset();
  mockGroveBench.ptyIsAlive.mockResolvedValue(false);
});

describe('TerminalPanel: its text', () => {
  it('draws what the shell printed before it opened, without answering its questions again', async () => {
    let arrive: (data: string, replay?: boolean) => void = () => {};
    mockGroveBench.onPtyData.mockImplementationOnce(((_id: string, callback: typeof arrive) => { arrive = callback; return () => {}; }) as never);
    mockGroveBench.ptyIsAlive.mockResolvedValue(true);
    mockGroveBench.ptyWrite.mockClear();
    mockGroveBench.ptyReplay.mockClear();
    render(TerminalPanel, { sessionId: SID });
    await waitFor(() => expect(mockGroveBench.ptyReplay).toHaveBeenCalledWith(SID));
    xterm.written = [];
    arrive('npm run dev\x1b[6n', true);
    expect(xterm.written).toEqual(['\x1bcnpm run dev\x1b[6n']);
    expect(mockGroveBench.ptyWrite).not.toHaveBeenCalled();
    arrive('more\x1b[6n');
    expect(mockGroveBench.ptyWrite).toHaveBeenCalledWith(SID, '\x1b[1;1R');
  });

  it("tells xterm which Windows it runs on, resets for a new shell, and clears Windows' copy too", async () => {
    const { findByRole, getByRole } = render(TerminalPanel, { sessionId: SID });
    expect(xterm.options.windowsPty).toEqual({ backend: 'conpty', buildNumber: 26100 });
    await fireEvent.click(await findByRole('button', { name: 'Clear' }));
    expect(mockGroveBench.ptyClear).toHaveBeenCalledWith(SID);
    await fireEvent.click(getByRole('button', { name: 'Restart' }));
    expect(xterm.reset).toHaveBeenCalled();
  });
});

describe('TerminalPanel: starting the shell', () => {
  it('says Starting while the shell starts (a new thread waits for its worktree), then Running', async () => {
    let answer: ((r: PtySpawnResult) => void) | undefined;
    mockGroveBench.ptySpawn.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    const { getByText, queryByText, getByRole } = render(TerminalPanel, { sessionId: SID });

    await waitFor(() => expect(answer).toBeDefined());
    expect(getByText('Starting…')).toBeInTheDocument();
    expect(queryByText('Stopped')).toBeNull();
    expect(getByRole('button', { name: 'Restart' })).toHaveAttribute('aria-disabled', 'true');

    answer!({ ok: true });
    await waitFor(() => expect(getByText('Running')).toBeInTheDocument());
    expect(getByRole('button', { name: 'Restart' })).not.toHaveAttribute('aria-disabled');
  });

  it('says why a start failed, and Try again starts it', async () => {
    mockGroveBench.ptySpawn.mockResolvedValueOnce({ ok: false, error: "This thread has no worktree, so there's nowhere to open the terminal." });
    const { findByText, getByText, getByRole, queryByRole } = render(TerminalPanel, { sessionId: SID });

    expect(await findByText(/Couldn't start the terminal: This thread has no worktree/)).toBeInTheDocument();
    expect(getByText("Couldn't start")).toBeInTheDocument();

    await fireEvent.click(getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(getByText('Running')).toBeInTheDocument());
    expect(queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(mockGroveBench.ptySpawn).toHaveBeenCalledTimes(2);
  });

  it("says when the shell picked in Settings isn't there, until dismissed or started again", async () => {
    mockGroveBench.ptySpawn.mockResolvedValue({ ok: true, missingShell: 'git-bash' });
    const { findByText, getByRole, queryByText } = render(TerminalPanel, { sessionId: SID });
    expect(await findByText(/Git Bash isn't available on this PC, so this is Command Prompt/)).toBeInTheDocument();
    await fireEvent.click(getByRole('button', { name: 'Dismiss' }));
    expect(queryByText(/isn't available/)).toBeNull();

    await fireEvent.click(getByRole('button', { name: 'Restart' }));
    expect(await findByText(/Git Bash isn't available/)).toBeInTheDocument();
    mockGroveBench.ptySpawn.mockResolvedValue({ ok: true });
    await fireEvent.click(getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(queryByText(/isn't available/)).toBeNull());
  });
});

describe('TerminalPanel: links under text of their own', () => {
  const range = { start: { x: 1, y: 1 }, end: { x: 5, y: 1 } };
  const clickLink = async (uri: string, over: MouseEventInit = {}) => {
    xterm.options.linkHandler!.activate(new MouseEvent('mouseup', over), uri, range);
    await tick();
  };

  it('shows where one goes, and opens it only when you say so', async () => {
    mockGroveBench.openExternal.mockClear();
    vi.mocked(xterm.focus).mockClear();
    const { getByRole, queryByRole } = render(TerminalPanel, { sessionId: SID });

    await clickLink('https://exаmple.com/a');
    expect(getByRole('alert')).toHaveTextContent('This link goes to https://xn--exmple-4nf.com/a');
    expect(mockGroveBench.openExternal).not.toHaveBeenCalled();
    await fireEvent.click(getByRole('button', { name: 'Cancel' }));
    expect(queryByRole('alert')).toBeNull();
    expect(mockGroveBench.openExternal).not.toHaveBeenCalled();
    expect(xterm.focus).toHaveBeenCalledOnce();

    await clickLink('https://example.com/b');
    await fireEvent.click(getByRole('button', { name: 'Open' }));
    expect(mockGroveBench.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/b');
    expect(queryByRole('alert')).toBeNull();
  });

  it('offers web links only', async () => {
    const { queryByRole } = render(TerminalPanel, { sessionId: SID });
    for (const uri of ['file:///C:/Windows/System32/calc.exe', 'vscode://file/x', 'javascript:alert(1)', 'not a link']) {
      await clickLink(uri);
      expect(queryByRole('alert')).toBeNull();
    }
    expect(xterm.options.linkHandler!.allowNonHttpProtocols).toBeFalsy();
  });
});

describe('TerminalPanel: the keyboard', () => {
  /** Whether the shell gets the key; false leaves it to Grove or the browser. */
  const shellGets = (key: string, over: KeyboardEventInit = {}) => xterm.keys!(new KeyboardEvent('keydown', { key, cancelable: true, ...over }));

  it('lets F6, Alt+1 to Alt+7 and Ctrl+1 to Ctrl+9 out to Grove, and leaves the rest to the shell', () => {
    render(TerminalPanel, { sessionId: SID });
    expect(shellGets('F6')).toBe(false);
    expect(shellGets('F6', { shiftKey: true })).toBe(false);
    for (const key of ['1', '2', '3', '4', '5', '6', '7']) expect(shellGets(key, { altKey: true })).toBe(false);
    for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) expect(shellGets(key, { ctrlKey: true })).toBe(false);
    expect(shellGets('é', { ctrlKey: true, code: 'Digit2' })).toBe(false);

    for (const key of ['Tab', 'Escape', 'F5']) expect(shellGets(key)).toBe(true);
    for (const key of ['r', 'b', 'n', 'g', 'l', 'f', 'c']) expect(shellGets(key, { ctrlKey: true })).toBe(true);
    for (const key of ['8', 'm', 't', 'e']) expect(shellGets(key, { altKey: true })).toBe(true);
    expect(shellGets('0', { ctrlKey: true })).toBe(true);
    expect(shellGets('2', { ctrlKey: true, code: 'Numpad2' })).toBe(true);
    // AltGr, which types a character.
    expect(shellGets('@', { ctrlKey: true, altKey: true, code: 'Digit2' })).toBe(true);
  });

  it('copies with Ctrl+C when something is selected, then interrupts again', () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    try {
      render(TerminalPanel, { sessionId: SID });
      xterm.selection = 'npm test';
      expect(shellGets('c', { ctrlKey: true })).toBe(false);
      expect(writeText).toHaveBeenCalledExactlyOnceWith('npm test');
      expect(xterm.selection).toBe('');
      expect(shellGets('c', { ctrlKey: true })).toBe(true);
      expect(writeText).toHaveBeenCalledOnce();
    } finally {
      xterm.selection = '';
      vi.unstubAllGlobals();
    }
  });

  it('leaves Ctrl+V to the browser, which pastes', () => {
    render(TerminalPanel, { sessionId: SID });
    const paste = new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, cancelable: true });
    expect(xterm.keys!(paste)).toBe(false);
    expect(paste.defaultPrevented).toBe(false);
  });

  it('says how to leave, where F6 and Alt+4 come in too', () => {
    const { container } = render(TerminalPanel, { sessionId: SID });
    const input = container.querySelector('textarea')!;
    expect(input).toHaveAttribute('data-region-focus');
    expect(input).toHaveAccessibleDescription('F6 leaves the terminal');
  });

  it('keeps the keyboard on the toolbar as Kill and Try again go', async () => {
    const { findByRole, getByRole, getByText } = render(TerminalPanel, { sessionId: SID });
    const kill = await findByRole('button', { name: 'Kill' });
    kill.focus();
    await fireEvent.click(kill);
    await waitFor(() => expect(getByText('Stopped')).toBeInTheDocument());
    await waitFor(() => expect(getByRole('button', { name: 'Restart' })).toHaveFocus());

    mockGroveBench.ptySpawn.mockResolvedValueOnce({ ok: false, error: 'No shell.' });
    await fireEvent.click(getByRole('button', { name: 'Restart' }));
    const again = await findByRole('button', { name: 'Try again' });
    again.focus();
    await fireEvent.click(again);
    await waitFor(() => expect(getByRole('button', { name: 'Restart' })).toHaveFocus());
  });
});
