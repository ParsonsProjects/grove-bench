import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte';

import '../__mocks__/setup.js';
import ReviewDiffPanel from './ReviewDiffPanel.svelte';
import { reviewStore } from '../stores/review.svelte.js';
import { panelStore } from '../stores/panels.svelte.js';
import type { FileDiffResult, GitStatusEntry } from '../../shared/types.js';

// jsdom doesn't have it. The paths here need no escaping.
vi.stubGlobal('CSS', { escape: (s: string) => s });

const SID = 'review-panel';

function entry(filePath: string, over: Partial<GitStatusEntry> = {}): GitStatusEntry {
  return { filePath, status: 'modified', staged: false, contentHash: `${filePath}-1`, ...over };
}
function patchOf(...body: string[]): FileDiffResult {
  return { kind: 'text', patch: ['--- a/f', '+++ b/f', ...body, ''].join('\n') };
}

/** The panel over these files, with `diffs` (by file key) as what git says. */
function open(entries: GitStatusEntry[], diffs: Record<string, FileDiffResult> = {}, over: Record<string, unknown> = {}) {
  const loadDiff = vi.fn((e: GitStatusEntry) =>
    Promise.resolve(diffs[`${e.filePath}:${e.staged}`] ?? patchOf('@@ -1 +1 @@', '-old', `+new ${e.filePath}`)));
  const view = render(ReviewDiffPanel, {
    sessionId: SID,
    sourceKey: 'working',
    entries,
    loadDiff,
    loadFileLines: () => Promise.resolve({ lines: null }),
    emptyTitle: 'Nothing changed',
    panel: 'changesFiles',
    ...over,
  });
  const { container } = view;
  const row = (key: string) => container.querySelector<HTMLElement>(`[data-file-key="${key}"]`)!;
  const box = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const plus = (side: string, line: number) => container.querySelector<HTMLElement>(`.diff-add-comment[data-side="${side}"][data-line="${line}"]`)!;
  const shows = (text: string) => waitFor(() => expect(container).toHaveTextContent(text));
  return { ...view, loadDiff, row, box, plus, shows };
}

beforeEach(() => {
  panelStore.collapsed = {};
});
afterEach(() => {
  cleanup();
  reviewStore.clear(SID);
  localStorage.clear();
});

describe('Viewed', () => {
  it('ticks the box for the file shown, not for the one it was ticked on', async () => {
    const { row, box, shows } = open([entry('a.ts'), entry('b.ts'), entry('c.ts')]);
    await shows('new a.ts');
    await fireEvent.click(box());
    // On to b.ts, which hasn't been viewed.
    expect(row('b.ts:false')).toHaveAttribute('aria-current', 'true');
    expect(box()).not.toBeChecked();
    await fireEvent.click(box());
    expect(row('c.ts:false')).toHaveAttribute('aria-current', 'true');
    expect(box()).not.toBeChecked();
    expect(row('b.ts:false')).toHaveAttribute('data-viewed', 'true');
    await fireEvent.click(row('a.ts:false'));
    expect(box()).toBeChecked();
    await fireEvent.click(box());
    expect(box()).not.toBeChecked();
    expect(row('a.ts:false')).not.toHaveAttribute('data-viewed');
  });
});

describe('A diff with no content hash to check it by', () => {
  const plain = (path: string) => entry(path, { contentHash: undefined, additions: 1, deletions: 1 });
  const amount = (n: string) => patchOf('@@ -1 +1 @@', '-amount = 1', `+amount = ${n}`);

  it('is read again after each status, though the counts are the same', async () => {
    const diffs: Record<string, FileDiffResult> = { 'c.ts:false': amount('10') };
    const files = () => ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map(plain);
    const { row, rerender, shows, container, loadDiff } = open(files(), diffs);
    await shows('new a.ts');
    await fireEvent.click(row('c.ts:false'));
    await shows('amount = 10');
    await fireEvent.click(row('a.ts:false'));
    await shows('new a.ts');

    // c.ts, no longer next to the selected file, is edited again. The reply
    // for it is held back to see what shows until then.
    await rerender({ entries: files() });
    loadDiff.mockImplementation(() => new Promise(() => {}));
    await fireEvent.click(row('c.ts:false'));
    expect(row('c.ts:false')).toHaveAttribute('aria-current', 'true');
    expect(container).not.toHaveTextContent('amount = 10');
  });

  it('is read again when its file is selected', async () => {
    const diffs: Record<string, FileDiffResult> = { 'b.ts:false': amount('10') };
    const { row, shows, loadDiff } = open([plain('a.ts'), plain('b.ts')], diffs);
    // Read with a.ts, as the file next to it.
    await waitFor(() => expect(loadDiff).toHaveBeenCalledTimes(2));
    await shows('new a.ts');
    diffs['b.ts:false'] = amount('9999');
    await fireEvent.click(row('b.ts:false'));
    await shows('amount = 9999');
    // Once: the file next to it isn't read again for that.
    expect(loadDiff).toHaveBeenCalledTimes(3);
  });
});
