import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ThreadMarks, type MarkAnchor } from './thread-marks.js';

/** jsdom has no CSS Custom Highlight API: a stand-in that records what is painted. */
class FakeHighlight {
  priority = 0;
  ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}
const painted = new Map<string, FakeHighlight>();

let container: HTMLDivElement;

beforeEach(() => {
  painted.clear();
  vi.stubGlobal('Highlight', FakeHighlight);
  vi.stubGlobal('CSS', { highlights: painted });
  container = document.createElement('div');
  container.innerHTML = '<div data-msg-id="m1"><p>Pick a port: 8080 or 3000?</p></div><div data-msg-id="m2"><p>Done.</p></div>';
  document.body.appendChild(container);
});

afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
});

const anchor = (key: string, kind: MarkAnchor['kind'], exact: string, rows = ['m1']): MarkAnchor =>
  ({ key, kind, rows, quote: { exact, prefix: '', suffix: '' } });

const paintedText = (name: string) => painted.get(name)?.ranges.map((r) => r.toString()) ?? [];

describe('ThreadMarks', () => {
  it('paints each passage under its kind, a comment over a bookmark', () => {
    const marks = new ThreadMarks('pane', container);
    marks.setAnchors([anchor('b:1', 'bookmark', 'Pickaport'), anchor('c:1', 'comment', '8080or3000?')]);
    marks.resolve();

    expect(paintedText('grove-bookmark')).toEqual(['Pick a port']);
    expect(paintedText('grove-comment')).toEqual(['8080 or 3000?']);
    expect(painted.get('grove-comment')!.priority).toBeGreaterThan(painted.get('grove-bookmark')!.priority);
    expect(marks.rangeOf('c:1')?.toString()).toBe('8080 or 3000?');
    marks.destroy();
  });

  it('looks in the next row when the first does not have it, and skips rows not drawn', () => {
    const marks = new ThreadMarks('pane', container);
    marks.setAnchors([anchor('b:1', 'bookmark', 'Done.', ['gone', 'm1', 'm2'])]);
    marks.resolve();
    expect(paintedText('grove-bookmark')).toEqual(['Done.']);
    marks.destroy();
  });

  it('finds a passage again once its row is drawn anew', async () => {
    const onresolved = vi.fn();
    const marks = new ThreadMarks('pane', container, onresolved);
    marks.setAnchors([anchor('c:1', 'comment', '8080')]);
    marks.resolve();
    const before = marks.rangeOf('c:1');

    container.querySelector('[data-msg-id="m1"]')!.innerHTML = '<p>Pick a port: <code>8080</code> or 3000?</p>';
    await vi.waitFor(() => expect(marks.rangeOf('c:1')).not.toBe(before));

    expect(marks.rangeOf('c:1')?.toString()).toBe('8080');
    expect(paintedText('grove-comment')).toEqual(['8080']);
    expect(onresolved).toHaveBeenCalledTimes(2);
    marks.destroy();
  });

  it('looks again only when a row changes, not when the rest of the thread does', async () => {
    const onresolved = vi.fn();
    const marks = new ThreadMarks('pane', container, onresolved);
    marks.setAnchors([anchor('c:1', 'comment', 'notthereyet')]);
    marks.resolve();
    expect(onresolved).toHaveBeenCalledTimes(1);

    // The reply being written, under the rows.
    const live = document.createElement('div');
    container.appendChild(live);
    live.textContent = 'streaming...';
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(onresolved).toHaveBeenCalledTimes(1);

    // The row gets the passage.
    container.querySelector('[data-msg-id="m1"] p')!.textContent = 'not there yet';
    await vi.waitFor(() => expect(marks.rangeOf('c:1')?.toString()).toBe('not there yet'));
    marks.destroy();
  });

  it('finds a passage in a row drawn just before an explicit look', () => {
    const marks = new ThreadMarks('pane', container);
    marks.setAnchors([anchor('c:1', 'comment', 'Older')]);
    marks.resolve();
    expect(marks.rangeOf('c:1')).toBeUndefined();

    const row = document.createElement('div');
    row.dataset.msgId = 'm0';
    row.textContent = 'Older answer';
    container.prepend(row);
    marks.setAnchors([anchor('c:1', 'comment', 'Older', ['m0'])]);
    marks.resolve();
    expect(marks.rangeOf('c:1')?.toString()).toBe('Older');
    marks.destroy();
  });

  it('takes its marks away when destroyed, leaving other panes', () => {
    const other = new ThreadMarks('other', container);
    other.setAnchors([anchor('b:2', 'bookmark', 'Done.', ['m2'])]);
    other.resolve();
    const marks = new ThreadMarks('pane', container);
    marks.setAnchors([anchor('b:1', 'bookmark', 'Pickaport')]);
    marks.resolve();
    expect(paintedText('grove-bookmark')).toEqual(['Done.', 'Pick a port']);

    marks.destroy();
    expect(paintedText('grove-bookmark')).toEqual(['Done.']);
    other.destroy();
    expect(painted.has('grove-bookmark')).toBe(false);
  });

  it('says which comment is under a point', () => {
    const marks = new ThreadMarks('pane', container);
    marks.setAnchors([anchor('b:1', 'bookmark', 'Pickaport'), anchor('c:1', 'comment', '8080')]);
    marks.resolve();
    const text = container.querySelector('p')!.firstChild!;
    const at = (offset: number) => {
      const range = document.createRange();
      range.setStart(text, offset);
      return range;
    };
    // jsdom has no layout: say which character each point is on.
    document.caretRangeFromPoint = (x: number) => at(x);

    expect(marks.markAt('Pick a port: 80'.length, 0, ['comment'])).toBe('c:1');
    expect(marks.markAt(2, 0, ['comment'])).toBeNull();
    expect(marks.markAt(2, 0, ['bookmark'])).toBe('b:1');
    Reflect.deleteProperty(document, 'caretRangeFromPoint');
    marks.destroy();
  });

  it('paints nothing, and fails nothing, without the Highlight API', () => {
    vi.unstubAllGlobals();
    const marks = new ThreadMarks('pane', container);
    marks.setAnchors([anchor('c:1', 'comment', '8080')]);
    marks.resolve();
    expect(marks.rangeOf('c:1')?.toString()).toBe('8080');
    marks.destroy();
  });
});
