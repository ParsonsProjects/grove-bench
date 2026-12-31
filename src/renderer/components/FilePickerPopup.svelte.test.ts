import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { tick } from 'svelte';

import FilePickerPopup from './FilePickerPopup.svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { store } from '../stores/sessions.svelte.js';

const flush = () => new Promise((r) => setTimeout(r, 0));
const scrollIntoView = vi.fn();

let sessionCounter = 0;

beforeEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
  scrollIntoView.mockClear();
  mockGroveBench.listFiles.mockResolvedValue(Array.from({ length: 30 }, (_, i) => `f${String(i).padStart(2, '0')}.ts`));
});

afterEach(() => {
  cleanup();
});

async function renderPicker(query = '') {
  const onselect = vi.fn();
  // A fresh session id per test: the listing cache is module-level.
  const { component } = render(FilePickerPopup, { sessionId: `picker-${sessionCounter++}`, query, listId: 'files', onselect, onclose: vi.fn() });
  await flush();
  return { component, onselect };
}

const key = (k: string, shiftKey = false) => new KeyboardEvent('keydown', { key: k, shiftKey, cancelable: true });
const selected = () => screen.getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true');

describe('FilePickerPopup', () => {
  it('lists every file changed on the branch first, whichever Changes shows, but for one that is gone', async () => {
    const id = `picker-${sessionCounter}`;
    mockGroveBench.getGitStatus.mockResolvedValue({
      entries: [{ filePath: 'f20.ts', status: 'modified', staged: false }],
      changed: [{ filePath: 'f10.ts', committed: true }, { filePath: 'f11.ts', committed: true, uncommitted: true, gone: true }, { filePath: 'f20.ts', uncommitted: true }],
    });
    try {
      await renderPicker();
      await flush();
      expect(screen.getAllByRole('option').slice(0, 3).map((o) => o.textContent?.match(/f\d+\.ts/)?.[0])).toEqual(['f10.ts', 'f20.ts', 'f00.ts']);
    } finally {
      gitStatusStore.clear(id);
      mockGroveBench.getGitStatus.mockReset();
    }
  });

  it('moves the selection with the arrow keys and scrolls it into view', async () => {
    const { component } = await renderPicker();
    for (let i = 0; i < 14; i++) component.handleKeydown(key('ArrowDown'));
    await flush();

    expect(selected()).toHaveTextContent('f14.ts');
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(selected());
  });

  it('selects the highlighted file with Enter', async () => {
    const { component, onselect } = await renderPicker();
    component.handleKeydown(key('ArrowDown'));
    component.handleKeydown(key('ArrowDown'));
    expect(component.handleKeydown(key('Enter'))).toBe(true);
    expect(onselect).toHaveBeenCalledWith('f02.ts');
  });

  it('leaves Enter to the prompt when nothing matches', async () => {
    const { component, onselect } = await renderPicker('zzz-nothing');
    expect(screen.getByText('No matches')).toBeInTheDocument();
    expect(component.handleKeydown(key('Enter'))).toBe(false);
    expect(onselect).not.toHaveBeenCalled();
  });

  it('moves the selection to the row under the mouse', async () => {
    await renderPicker();
    const row = screen.getAllByRole('option')[5];
    row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    await flush();
    expect(selected()).toBe(row);
  });

  it('picks the row clicked with the main button only', async () => {
    const { onselect } = await renderPicker();
    const row = screen.getAllByRole('option')[5];
    await fireEvent.mouseDown(row, { button: 2 });
    await fireEvent.mouseDown(row, { button: 1 });
    expect(onselect).not.toHaveBeenCalled();
    await fireEvent.mouseDown(row);
    expect(onselect).toHaveBeenCalledExactlyOnceWith('f05.ts');
  });

  it('leaves Shift+Tab, Shift+Enter and Shift+arrows to the prompt', async () => {
    const { component, onselect } = await renderPicker();
    for (const k of ['Tab', 'Enter', 'ArrowDown']) expect(component.handleKeydown(key(k, true))).toBe(false);
    await flush();
    expect(onselect).not.toHaveBeenCalled();
    expect(selected()).toHaveTextContent('f00.ts');
  });
});

describe('FilePickerPopup: threads', () => {
  beforeEach(() => {
    store.sessions = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}`, branch: `b${i}`, repoPath: '/repo', status: 'stopped' as const, displayName: `f1 thread ${i}`, lastActiveAt: i }));
  });
  afterEach(() => { store.sessions = []; });

  async function withThreads(query: string) {
    const onselect = vi.fn();
    const onthread = vi.fn();
    const { component } = render(FilePickerPopup, { sessionId: 't4', query, listId: 'files', onselect, threadsFrom: '/repo', onthread, onclose: vi.fn() });
    await flush();
    return { component, onselect, onthread };
  }

  it('lists the latest three over the files, with the first file still picked by Enter', async () => {
    const { component, onselect, onthread } = await withThreads('f1');
    const options = screen.getAllByRole('option').map((o) => o.textContent?.trim() ?? '');
    expect(options.slice(0, 3).every((t, i) => t.startsWith(`f1 thread ${3 - i}`))).toBe(true);
    expect(selected()).toHaveTextContent('f10.ts');
    component.handleKeydown(key('ArrowUp'));
    component.handleKeydown(key('Enter'));
    expect(onthread).toHaveBeenCalledWith('t1');
    expect(onselect).not.toHaveBeenCalled();
  });

  it('picks the thread clicked with the main button only', async () => {
    const { onthread } = await withThreads('f1');
    const row = screen.getAllByRole('option')[0];
    await fireEvent.mouseDown(row, { button: 2 });
    expect(onthread).not.toHaveBeenCalled();
    await fireEvent.mouseDown(row);
    expect(onthread).toHaveBeenCalledExactlyOnceWith('t3');
  });

  it('keeps its rows and selection when another thread becomes the last used', async () => {
    const { component, onthread } = await withThreads('thread-');
    component.handleKeydown(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    store.sessions = store.sessions.map((s) => (s.id === 't0' ? { ...s, lastActiveAt: 99 } : s));
    await tick();
    component.handleKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(onthread).toHaveBeenCalledWith('t2');
  });

  it('starts at the first thread when no file matches', async () => {
    const { component, onthread } = await withThreads('thread-2');
    component.handleKeydown(key('Enter'));
    expect(onthread).toHaveBeenCalledWith('t2');
  });
});
