import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import ThreadCommentBox from './ThreadCommentBox.svelte';

describe('ThreadCommentBox', () => {
  let container: HTMLDivElement;
  let range: Range;
  /** Where the passage's last line sits; jsdom has no layout. */
  let bottom = 36;
  const observers: { callback: ResizeObserverCallback; watched: Set<Element> }[] = [];

  beforeEach(() => {
    bottom = 36;
    observers.length = 0;
    vi.stubGlobal('ResizeObserver', class {
      watched = new Set<Element>();
      constructor(public callback: ResizeObserverCallback) { observers.push(this); }
      observe(el: Element) { this.watched.add(el); }
      unobserve(el: Element) { this.watched.delete(el); }
      disconnect() { this.watched.clear(); }
    });
    Range.prototype.getClientRects = () => [new DOMRect(10, bottom - 16, 100, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(10, bottom - 16, 100, 16);
    Element.prototype.scrollIntoView = vi.fn();

    // The thread's scroller: a fold above the passage, then the passage.
    container = document.createElement('div');
    container.innerHTML = '<details><summary>2 notes</summary><p>a note</p></details><p>Which port?</p>';
    document.body.append(container);
    range = document.createRange();
    range.selectNodeContents(container.querySelector('details + p')!);
  });

  afterEach(() => {
    cleanup();
    container.remove();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Range.prototype, 'getClientRects');
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  function renderBox(oncancel = vi.fn(), onsave = vi.fn()) {
    render(ThreadCommentBox, { container, range, layout: 0, body: 'typed', isNew: true, onsave, oncancel });
    return screen.getByRole('dialog', { name: 'New comment' });
  }

  it('is placed again when something in the thread changes size, not only the thread', async () => {
    const box = renderBox();
    expect(box.style.top).toBe('42px');
    // Each of the scroller's children is watched.
    const watching = observers.find((o) => o.watched.has(container));
    expect(watching?.watched.has(container.querySelector('details')!)).toBe(true);

    // The fold opens: the passage moves down, the scroller's size doesn't.
    bottom = 136;
    watching!.callback([], watching as unknown as ResizeObserver);
    await tick();
    expect(box.style.top).toBe('142px');
  });

  it('watches children added to the thread later', async () => {
    renderBox();
    const added = document.createElement('div');
    container.prepend(added);
    await vi.waitFor(() => expect(observers.some((o) => o.watched.has(added))).toBe(true));
  });

  it('leaves Escape and Ctrl+Enter to an IME that is composing', async () => {
    const oncancel = vi.fn();
    const onsave = vi.fn();
    renderBox(oncancel, onsave);
    const textarea = screen.getByRole('textbox');

    await fireEvent.keyDown(textarea, { key: 'Escape', isComposing: true });
    await fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(oncancel).not.toHaveBeenCalled();
    expect(onsave).not.toHaveBeenCalled();

    await fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onsave).toHaveBeenCalledOnce();
    await fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(oncancel).toHaveBeenCalledOnce();
  });
});
