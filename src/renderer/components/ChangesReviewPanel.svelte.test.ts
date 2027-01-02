import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';

import { mockGroveBench } from '../__mocks__/setup.js';
// Spied on, so a test can make the capped diffs give up as if out of time.
vi.mock('diff', async (importOriginal) => {
  const actual = await importOriginal<typeof import('diff')>();
  return { ...actual, createPatch: vi.fn(actual.createPatch) };
});

import { createPatch } from 'diff';
const { createPatch: realCreatePatch } = await vi.importActual<typeof import('diff')>('diff');
import ChangesReviewPanel from './ChangesReviewPanel.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { linkedStore } from '../stores/linked.svelte.js';
import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
import { changesFocusStore } from '../stores/changesFocus.svelte.js';
import { checkoutId } from '../../shared/checkout-id.js';
import { openPanel } from '../lib/open-panel.js';
import type { GitStatusEntry, GitStatusResult } from '../../shared/types.js';

// Counts syntax-highlight calls; otherwise the real module. The real
// large-diff rule decides, with line counts scaled by 100 so that over 20
// lines counts as large and a test needn't draw thousands of rows.
const highlights = vi.hoisted(() => ({ count: 0 }));
vi.mock('../lib/diff-highlight.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/diff-highlight.js')>();
  return {
    ...actual,
    isLargeDiff: (size: { lines: number; chars: number }) => actual.isLargeDiff({ lines: size.lines * 100, chars: size.chars }),
    highlightLine: (...args: Parameters<typeof actual.highlightLine>) => {
      highlights.count++;
      return actual.highlightLine(...args);
    },
  };
});

const SID = 'changes-session';
/** A second thread, whose panel shows the same files. */
const OTHER = 'other-session';

function entry(filePath: string, over: Partial<GitStatusEntry> = {}): GitStatusEntry {
  return { filePath, status: 'modified', staged: false, ...over };
}

function patch(line: string): string {
  return `--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+${line}\n`;
}

/** Diff lines render through highlight.js (tokens split into spans), so match on text content. */
function diffText(container: HTMLElement): string {
  return container.textContent ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  // Opening the tab reads the status: what a test put in the store stays,
  // unless it says git has something else.
  mockGroveBench.getGitStatus.mockImplementation(async (id: string) => gitStatusStore.getStatus(id));
  gitStatusStore.statusBySession = {};
  gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } };
  messageStore.messagesBySession = { [SID]: [] };
  messageStore.setIsRunning(SID, false);
  // The panel under test is on screen.
  store.activeSessionId = SID;
  messageStore.setActiveTab(SID, 'changes');
});

afterEach(() => {
  cleanup();
  // The stores outlive each test, and CI shuffles the order. A git status
  // refresh one test scheduled (after a revert, stage or commit) or left in
  // flight would land in the next and replace its files with the mock's; the
  // viewed state, sessions and mock results it set would carry over too.
  for (const id of new Set([SID, OTHER, ...Object.keys(gitStatusStore.statusBySession)])) gitStatusStore.clear(id);
  reviewStore.clear(SID);
  reviewStore.clear(OTHER);
  forgetAllTyped(SID);
  localStorage.clear();
  store.sessions = [];
  mockGroveBench.getGitStatus.mockReset();
  mockGroveBench.getDefaultBranch.mockReset();
  // Back to its default (an empty patch): a test may leave one that never answers.
  mockGroveBench.getFileDiff.mockReset();
  mockGroveBench.stageFile.mockReset();
  mockGroveBench.unstageFile.mockReset();
});

describe('ChangesReviewPanel — live diff while the agent is running', () => {
  it('shows the empty state while running instead of a "wait for the turn" placeholder', async () => {
    messageStore.setIsRunning(SID, true);
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    const { getByText, queryByText } = render(ChangesReviewPanel, { sessionId: SID });
    await tick();

    expect(getByText('Working tree clean')).toBeInTheDocument();
    expect(getByText('Edits show up here as the agent makes them')).toBeInTheDocument();
    expect(queryByText(/changes will appear when the turn completes/i)).toBeNull();
  });

  it('renders changed files and their diff while running', async () => {
    messageStore.setIsRunning(SID, true);
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('first') });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')] } };

    const { container, queryByText } = render(ChangesReviewPanel, { sessionId: SID });

    await waitFor(() => expect(diffText(container)).toContain('first'));
    expect(container.querySelector('[data-file-key="src/a.ts:false"]')).not.toBeNull();
    expect(queryByText('Working tree clean')).toBeNull();
  });

  it('keeps the current diff on screen while a status refresh reloads it', async () => {
    let resolveSecond: ((v: { kind: 'text'; patch: string }) => void) | undefined;
    mockGroveBench.getFileDiff
      .mockResolvedValueOnce({ kind: 'text', patch: patch('first') })
      .mockImplementationOnce(() => new Promise((res) => { resolveSecond = res; }));
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')] } };

    const { container, queryByText } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('first'));

    // A git status refresh mid-turn hands back a fresh entries array for the same file.
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { additions: 1 })] } };
    await tick();

    // Old content stays visible until the new patch arrives — no "No diff available" flash.
    expect(diffText(container)).toContain('first');
    expect(queryByText('No diff available')).toBeNull();
    expect(mockGroveBench.getFileDiff).toHaveBeenCalledTimes(2);

    resolveSecond!({ kind: 'text', patch: patch('second') });
    await waitFor(() => expect(diffText(container)).toContain('second'));
    expect(diffText(container)).not.toContain('first');
  });

  it('drops cached diffs for files that left the status and moves the selection', async () => {
    mockGroveBench.getFileDiff.mockImplementation(async (_sid, filePath) =>
      ({ kind: 'text' as const, patch: patch(`content of ${filePath}`) }));
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts'), entry('src/b.ts')] } };

    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('content of src/a.ts'));

    // a.ts reverted by the agent; only b.ts remains.
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/b.ts')] } };
    await waitFor(() => expect(diffText(container)).toContain('content of src/b.ts'));
    expect(container.querySelector('[data-file-key="src/a.ts:false"]')).toBeNull();
    expect(diffText(container)).not.toContain('content of src/a.ts');
  });

  it('ignores a stale diff response that lands after a newer one', async () => {
    let resolveFirst: ((v: { kind: 'text'; patch: string }) => void) | undefined;
    mockGroveBench.getFileDiff
      .mockImplementationOnce(() => new Promise((res) => { resolveFirst = res; }))
      .mockResolvedValueOnce({ kind: 'text', patch: patch('newer') });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')] } };

    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await tick();
    // Refresh before the first fetch resolves.
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { additions: 2 })] } };
    await waitFor(() => expect(diffText(container)).toContain('newer'));

    resolveFirst!({ kind: 'text', patch: patch('stale') });
    await tick();
    expect(diffText(container)).not.toContain('stale');
    expect(diffText(container)).toContain('newer');
  });
});

import { fireEvent } from '@testing-library/svelte';
import { linkedReviewKey, reviewStore } from '../stores/review.svelte.js';
import { panelStore } from '../stores/panels.svelte.js';
import { forgetAllTyped } from '../lib/typed-text.js';

/** A number as the notice shows it, spaced as Testing Library reads text. */
const count = (n: number) => n.toLocaleString().replace(/\s/g, ' ');

function hunkPatch(): string {
  // One hunk starting at line 10 of a longer file, so context can be expanded above and below.
  return [
    '--- a/src/a.ts', '+++ b/src/a.ts',
    '@@ -10,3 +10,3 @@',
    ' const keep = 1;',
    '-const value = foo(1);',
    '+const value = bar(1);',
    ' const tail = 2;',
    '',
  ].join('\n');
}

describe('ChangesReviewPanel — review features', () => {
  beforeEach(() => {
    panelStore.collapsed = {};
    reviewStore.clear(SID);
    localStorage.clear();
    gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } };
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: hunkPatch() });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { contentHash: 'h1' }), entry('src/b.ts', { contentHash: 'h2' })] } };
  });

  it('highlights changed words inside a paired del/add line', async () => {
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(container.querySelectorAll('mark.diff-mark').length).toBeGreaterThan(0));
    const marks = [...container.querySelectorAll('mark.diff-mark')].map(m => m.textContent);
    expect(marks).toEqual(['foo', 'bar']);
  });

  it('offers expandable context and splices in file lines on expand', async () => {
    const file = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    mockGroveBench.getFileLines.mockResolvedValue({ lines: file });
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(container.querySelectorAll('[data-expander]').length).toBe(2));

    // The gap above the hunk is 9 lines: a single "show all" control.
    const above = container.querySelector('[data-expander] button') as HTMLButtonElement;
    expect(above.textContent).toContain('9 hidden lines');
    await fireEvent.click(above);
    await waitFor(() => expect(diffText(container)).toContain('line 9'));
    expect(mockGroveBench.getFileLines).toHaveBeenCalledWith(SID, 'src/a.ts', false, {});
    expect(diffText(container)).toContain('line 1');
    // Below the hunk the file has 30 lines, so 18 remain hidden.
    expect(container.querySelectorAll('[data-expander]').length).toBe(1);
    expect(container.querySelector('[data-expander]')!.textContent).toContain('18 hidden lines');
  });

  it('opens a long stretch of hidden lines in steps, and says so on the button', async () => {
    mockGroveBench.getFileLines.mockResolvedValue({ lines: Array.from({ length: 1500 }, (_, i) => `line ${i + 1}`) });
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(container.querySelectorAll('[data-expander]').length).toBe(2));
    const last = () => [...container.querySelectorAll<HTMLElement>('[data-expander]')].at(-1)!;
    const button = () => [...last().querySelectorAll('button')].at(-1)!;
    await fireEvent.click(button());
    // 12 lines are in the hunk or above it.
    await waitFor(() => expect(last()).toHaveTextContent('488 hidden lines'));
    expect(button()).toHaveTextContent(/^all$/);
  });

  it('tracks viewed files, clears on content change, and advances to the next file', async () => {
    const { container, getByLabelText } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('bar'));

    const box = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(box.checked).toBe(false);
    await fireEvent.click(box);
    await tick();
    expect(container.querySelector('[data-file-key="src/a.ts:false"]')!.getAttribute('data-viewed')).toBe('true');
    // Selection moved on to the next unviewed file.
    expect(container.querySelector('[data-file-key="src/b.ts:false"]')!.className).toContain('border-primary');
    expect(diffText(container)).toContain('1 of 2 viewed');

    // Agent edits a.ts again: the hash changes, viewed clears, marker appears.
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { contentHash: 'h1-changed' }), entry('src/b.ts', { contentHash: 'h2' })] } };
    await tick();
    const a = container.querySelector('[data-file-key="src/a.ts:false"]')!;
    expect(a.getAttribute('data-viewed')).toBeNull();
    expect(a.getAttribute('data-changed-since-viewed')).toBe('true');
    expect(getByLabelText('Changed files')).toBeInTheDocument();
  });

  it('collects line comments and sends them as one prompt', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
    const { container, getByText, getByPlaceholderText } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('bar'));

    await fireEvent.click(container.querySelector('button[data-side="new"][data-line="11"]')!);
    await tick();
    const box = getByPlaceholderText('What should the agent change here?') as HTMLTextAreaElement;
    await fireEvent.input(box, { target: { value: 'Use baz instead' } });
    await fireEvent.click(getByText('Add comment'));
    await tick();

    expect(container.querySelectorAll('[data-review-comment]').length).toBe(1);
    expect(getByText('1 review comment')).toBeInTheDocument();
    expect(container.querySelector('[data-file-key="src/a.ts:false"]')!.textContent).toContain('1');

    await fireEvent.click(getByText('Send to agent'));
    expect(submit).toHaveBeenCalledTimes(1);
    const prompt = submit.mock.calls[0][1].outgoing;
    expect(prompt).toContain('### src/a.ts:11');
    expect(prompt).toContain('const value = bar(1);');
    expect(prompt).toContain('Use baz instead');
    expect(reviewStore.getComments(SID)).toEqual([]);
    submit.mockRestore();
  });

  it('closes an open comment box when another file is selected', async () => {
    const { container, getByPlaceholderText, queryByPlaceholderText, getByRole } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('bar'));
    await fireEvent.click(container.querySelector('button[data-side="new"][data-line="11"]')!);
    await tick();
    await fireEvent.input(getByPlaceholderText('What should the agent change here?'), { target: { value: 'meant for a.ts' } });

    await fireEvent.click(container.querySelector('[data-file-key="src/b.ts:false"]')!);
    await tick();
    await waitFor(() => expect(container.querySelector('[data-file-key="src/b.ts:false"]')!.className).toContain('border-primary'));

    expect(queryByPlaceholderText('What should the agent change here?')).toBeNull();
    expect(reviewStore.getComments(SID)).toEqual([]);
    // What was typed is kept, for a.ts.
    expect(getByRole('button', { name: '1 unfinished comment' })).toBeInTheDocument();
  });

  it('scrolls its own file list, not a hidden panel showing the same file', async () => {
    messageStore.messagesBySession[OTHER] = [];
    gitStatusStore.statusBySession = { ...gitStatusStore.statusBySession, [OTHER]: gitStatusStore.statusBySession[SID] };
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
    try {
      render(ChangesReviewPanel, { sessionId: OTHER }); // first in the page
      const { container } = render(ChangesReviewPanel, { sessionId: SID });
      await waitFor(() => expect(diffText(container)).toContain('bar'));

      // Ticking "Viewed" moves on to b.ts and scrolls it into view.
      await fireEvent.click(container.querySelector('input[type="checkbox"]')!);
      await waitFor(() => expect(scrolled.length).toBeGreaterThan(0));
      const mine = container.querySelector('[data-file-key="src/b.ts:false"]')!;

      expect(scrolled.at(-1)).toBe(mine);
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('keeps the typed comment when Shift+click widens its range', async () => {
    const { container, getByPlaceholderText } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('bar'));
    await fireEvent.click(container.querySelector('button[data-side="new"][data-line="10"]')!);
    await tick();
    await fireEvent.input(getByPlaceholderText('What should the agent change here?'), { target: { value: 'both lines' } });

    await fireEvent.click(container.querySelector('button[data-side="new"][data-line="11"]')!, { shiftKey: true });
    await tick();

    expect(container.textContent).toContain('Comment on line 10–11');
    expect((getByPlaceholderText('What should the agent change here?') as HTMLTextAreaElement).value).toBe('both lines');
  });

  it('switches to Committed: reads what the commits changed, and hides staging', async () => {
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [entry('src/committed.ts', { status: 'renamed', origPath: 'src/old.ts', contentHash: 'c1' })], baseRef: 'main', committed: 1, uncommitted: 2 });
    mockGroveBench.getFileLines.mockResolvedValue({ lines: Array.from({ length: 30 }, (_, i) => `line ${i + 1}`) });
    const { container, getByText, getByRole, queryByText } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(getByText('Stage')).toBeInTheDocument());

    await fireEvent.click(getByRole('radio', { name: /^Committed/ }));
    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith(SID, { scope: 'branch', base: 'main', waiting: true }));
    await waitFor(() => expect(container.querySelector('[data-file-key="src/committed.ts:false"]')).not.toBeNull());
    expect(getByRole('radio', { name: 'Committed · 1' })).toBeChecked();
    expect(getByRole('radio', { name: 'Uncommitted · 2' })).not.toBeChecked();
    expect(queryByText('Stage')).toBeNull();
    expect(queryByText('Revert')).toBeNull();
    expect(getByText('vs main')).toBeInTheDocument();
    // Its diffs and their lines come from the commits, not the working files.
    await waitFor(() => expect(mockGroveBench.getFileDiff).toHaveBeenCalledWith(SID, 'src/committed.ts', false, { base: 'main', renamedFrom: 'src/old.ts' }));
    await fireEvent.click(await waitFor(() => container.querySelector('[data-expander] button')!));
    await waitFor(() => expect(mockGroveBench.getFileLines).toHaveBeenCalledWith(SID, 'src/committed.ts', false, { base: 'main' }));
  });

  it('folds the file list to a rail of status letters, remembered per tab', async () => {
    const { container, getByLabelText, queryByPlaceholderText } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('bar'));
    const sidebar = getByLabelText('Changed files');

    await fireEvent.click(getByLabelText('Collapse file list'));
    expect(mockGroveBench.setCollapsedPanels).toHaveBeenCalledWith({ changesFiles: true });
    expect(queryByPlaceholderText('Filter files...')).toBeNull();
    expect(getByLabelText('Changed files')).toBe(sidebar);
    const b = sidebar.querySelector('[data-file-key="src/b.ts:false"]') as HTMLButtonElement;
    expect(b.textContent?.trim()).toBe('M');
    expect(b.title).toBe('src/b.ts');

    // Still a working file list: picking a letter opens that file, arrows walk the rail.
    await fireEvent.click(b);
    expect(b.className).toContain('border-primary');
    await fireEvent.keyDown(sidebar, { key: 'ArrowUp' });
    expect(sidebar.querySelector('[data-file-key="src/a.ts:false"]')!.className).toContain('border-primary');

    await fireEvent.click(getByLabelText('Expand file list'));
    expect(queryByPlaceholderText('Filter files...')).not.toBeNull();
  });

  it('shows the scope toggle and a branch message in the empty state', async () => {
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [], scopeError: 'No merge base with main' });
    const { getByText } = render(ChangesReviewPanel, { sessionId: SID });
    expect(getByText('Working tree clean')).toBeInTheDocument();
    await fireEvent.click(getByText('Committed'));
    await waitFor(() => expect(getByText('No merge base with main')).toBeInTheDocument());
  });
});

describe('ChangesReviewPanel — revert warnings', () => {
  async function openRevertFor(entries: GitStatusEntry[]) {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('x') });
    gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } }; // branch scope hides Revert
    gitStatusStore.statusBySession = { [SID]: { entries } };
    const view = render(ChangesReviewPanel, { sessionId: SID });
    const button = await waitFor(() => {
      const b = view.getAllByRole('button').find((el) => /^(Revert|Discard)$/.test(el.textContent?.trim() ?? ''));
      if (!b) throw new Error('no revert button yet');
      return b;
    });
    button.click();
    await tick();
    return view;
  }

  it('says a staged revert also drops the file\'s unstaged edits', async () => {
    const view = await openRevertFor([entry('src/a.ts', { staged: true }), entry('src/a.ts', { staged: false })]);
    expect(await view.findByText(/its unstaged edits too/)).toBeInTheDocument();
  });

  it('says an unstaged revert of a partly staged file goes back to what is staged', async () => {
    const view = await openRevertFor([entry('src/a.ts', { staged: false }), entry('src/a.ts', { staged: true })]);
    const dialog = within(await view.findByRole('dialog'));
    expect(dialog.getByText(/will be reset/)).toHaveTextContent('src/a.ts will be reset to its staged version, discarding the unstaged edits shown here.');
  });

  it('passes what was shown when it was asked, so what was written since is kept', async () => {
    const rows = (file: string) => [entry('src/a.ts', { staged: true, contentHash: 'h-i' }), entry('src/a.ts', { staged: false, contentHash: `i-${file}` }), entry('src/b.ts', { contentHash: 'other' })];
    const view = await openRevertFor(rows('f'));
    gitStatusStore.statusBySession = { [SID]: { entries: rows('later') } };
    await fireEvent.click(within(await view.findByRole('dialog')).getByRole('button', { name: 'Revert' }));
    expect(mockGroveBench.revertFile).toHaveBeenCalledWith(SID, 'src/a.ts', true, undefined, false, ['h-i', 'i-f']);
  });

  // 'copied': one like another file, with status.renames=copies.
  it.each(['added', 'copied'] as const)('says reverting a file added with git add -N deletes it, shown as %s', async (status) => {
    const view = await openRevertFor([entry('src/new.ts', { staged: false, status })]);
    const dialog = within(await view.findByRole('dialog'));
    expect(dialog.getByText('Discard file?')).toBeInTheDocument();
    expect(dialog.getByText(/was added with/)).toHaveTextContent('src/new.ts was added with git add -N, so git has none of its content, and reverting it deletes it from disk. This cannot be undone.');
    await fireEvent.click(dialog.getByRole('button', { name: 'Discard' }));
    expect(mockGroveBench.revertFile).toHaveBeenCalledWith(SID, 'src/new.ts', false, undefined, false, [undefined]);
  });

  it('says reverting a staged copy deletes it', async () => {
    const view = await openRevertFor([entry('src/copy.ts', { staged: true, status: 'copied', origPath: 'src/orig.ts' })]);
    const dialog = within(await view.findByRole('dialog'));
    expect(dialog.getByText('Discard file?')).toBeInTheDocument();
    expect(dialog.getByText(/is a new file, so reverting it deletes it from disk/)).toBeInTheDocument();
  });

  it('undoes a rename: says the old path comes back, and passes it', async () => {
    const view = await openRevertFor([entry('src/new.ts', { staged: true, status: 'renamed', origPath: 'src/old.ts' })]);
    const dialog = within(await view.findByRole('dialog'));
    expect(dialog.getByText(/was renamed from/)).toHaveTextContent('src/new.ts was renamed from src/old.ts. Reverting puts src/old.ts back as last committed and deletes src/new.ts, with the changes shown here. This cannot be undone.');
    await fireEvent.click(dialog.getByRole('button', { name: 'Revert' }));
    expect(mockGroveBench.revertFile).toHaveBeenCalledWith(SID, 'src/new.ts', true, 'src/old.ts', false, [undefined]);
  });

  it('shows why a revert failed, next to its button', async () => {
    mockGroveBench.revertFile.mockRejectedValueOnce(new Error("Error invoking remote method 'file:revert': Error: Can't undo the rename while something is at src/old.ts. Move it, then try again."));
    const view = await openRevertFor([entry('src/new.ts', { staged: true, status: 'renamed', origPath: 'src/old.ts' })]);
    await fireEvent.click(within(await view.findByRole('dialog')).getByRole('button', { name: 'Revert' }));
    expect(await view.findByRole('alert')).toHaveTextContent(/^Can't undo the rename while something is at src\/old\.ts\. Move it, then try again\.$/);
  });

  it('says a deleted file was shown as deleted, so one written again since is kept', async () => {
    const view = await openRevertFor([entry('src/gone.ts', { staged: false, status: 'deleted' })]);
    await fireEvent.click(within(await view.findByRole('dialog')).getByRole('button', { name: 'Revert' }));
    expect(mockGroveBench.revertFile).toHaveBeenCalledWith(SID, 'src/gone.ts', false, undefined, true, [undefined]);
  });

  it("leaves a copy's source alone", async () => {
    const view = await openRevertFor([entry('src/copy.ts', { staged: true, status: 'copied', origPath: 'src/orig.ts' })]);
    await fireEvent.click(within(await view.findByRole('dialog')).getByRole('button', { name: 'Discard' }));
    expect(mockGroveBench.revertFile).toHaveBeenCalledWith(SID, 'src/copy.ts', true, undefined, false, [undefined]);
  });

  it('says reverting a staged new file deletes it', async () => {
    const view = await openRevertFor([entry('src/new.ts', { staged: true, status: 'added' })]);
    expect(await view.findByText(/is a new file, so reverting it deletes it from disk/)).toBeInTheDocument();
  });
});

describe('ChangesReviewPanel: staging', () => {
  function show(entries: GitStatusEntry[]) {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('x') });
    gitStatusStore.statusBySession = { [SID]: { entries } };
    return render(ChangesReviewPanel, { sessionId: SID });
  }

  it('offers no Discard for a repository inside the project, and stages all but it, saying so', async () => {
    const view = show([entry('vendor/x/', { status: 'untracked' }), entry('new.ts', { status: 'untracked' })]);
    await waitFor(() => expect(view.container).toHaveTextContent('vendor/x is a git repository of its own'));
    expect(view.queryByRole('button', { name: 'Discard' })).toBeNull();

    await fireEvent.click(view.getByRole('button', { name: 'stage all' }));
    expect(await view.findByText('Left out vendor/x: a git repository of its own.')).toBeInTheDocument();
    expect(mockGroveBench.stageFile.mock.calls).toEqual([[SID, 'new.ts']]);
  });

  const refuse = (message: string) => Promise.reject(new Error(`Error invoking remote method 'file:stage': Error: ${message}`));

  it("says why a file couldn't be unstaged", async () => {
    mockGroveBench.unstageFile.mockImplementationOnce(() => refuse('Unstage b/a.ts first.'));
    const view = show([entry('b', { staged: true })]);
    await fireEvent.click(view.getByRole('button', { name: 'Unstage' }));
    expect(await view.findByRole('alert')).toHaveTextContent(/^Unstage b\/a\.ts first\.$/);
  });

  it("says which files couldn't be staged all at once, and why, and goes on with the others", async () => {
    mockGroveBench.stageFile.mockImplementation(((_id: string, file: string) => (file === 'b.ts' ? refuse('b.ts has changed.') : Promise.resolve())) as never);
    const view = show([entry('a.ts'), entry('b.ts'), entry('c.ts')]);
    await fireEvent.click(view.getByRole('button', { name: 'stage all' }));
    expect(await view.findByRole('alert')).toHaveTextContent(/^Couldn't stage b\.ts: b\.ts has changed\.$/);
    expect((mockGroveBench.stageFile.mock.calls as unknown[][]).map(([, file]) => file)).toEqual(['a.ts', 'b.ts', 'c.ts']);

    // The next one starts afresh.
    mockGroveBench.stageFile.mockResolvedValue(undefined);
    await fireEvent.click(view.getByRole('button', { name: 'stage all' }));
    await waitFor(() => expect(view.queryByRole('alert')).toBeNull());
  });

  it('drops what it said of a file once that is no longer true, and only then', async () => {
    const own = entry('vendor/x/', { status: 'untracked' });
    mockGroveBench.stageFile.mockImplementation(((_id: string, file: string) => refuse(`${file} is busy.`)) as never);
    const view = show([entry('b.ts', { status: 'untracked' }), entry('c.ts', { status: 'untracked' }), own]);
    const now = async (entries: GitStatusEntry[], over: Partial<GitStatusResult> = {}) => {
      gitStatusStore.statusBySession = { [SID]: { entries, ...over } };
      await tick();
    };
    await fireEvent.click(view.getByRole('button', { name: 'stage all' }));
    const alert = await view.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't stage b.ts and c.ts: b.ts is busy.");

    await now([entry('b.ts', { status: 'untracked', contentHash: 'edited' }), entry('c.ts', { status: 'untracked' }), own]);
    expect(view.getByRole('alert')).toHaveTextContent("Couldn't stage b.ts and c.ts: b.ts is busy.");
    // A status that failed says nothing of the files.
    await now([], { error: 'git timed out' });
    await now([entry('b.ts', { staged: true, status: 'added' }), entry('c.ts', { status: 'untracked' }), own]);
    expect(view.getByRole('alert')).toHaveTextContent(/^Couldn't stage c\.ts: c\.ts is busy\.$/);
    expect(view.getByText('Left out vendor/x: a git repository of its own.')).toBeInTheDocument();

    await now([entry('a.ts')]);
    expect(view.queryByRole('alert')).toBeNull();
    expect(view.queryByText(/^Left out/)).toBeNull();
    // Nor does it come back with the file.
    await now([entry('c.ts', { status: 'untracked' }), own]);
    expect(view.queryByRole('alert')).toBeNull();
    expect(view.queryByText(/^Left out/)).toBeNull();
  });

  it("stops at a locked index, which main waited for already, and unstages a folder's files before one that had its name", async () => {
    mockGroveBench.unstageFile.mockImplementation(((_id: string, file: string) => (file === 'b.ts' ? refuse('Another git command is using this folder (index.lock).') : Promise.resolve())) as never);
    const view = show(['a', 'a/x.ts', 'b.ts', 'c.ts'].map((file) => entry(file, { staged: true })));
    await fireEvent.click(view.getByRole('button', { name: 'unstage all' }));
    expect(await view.findByRole('alert')).toHaveTextContent("Couldn't unstage b.ts, a/x.ts and a: Another git command is using this folder");
    expect((mockGroveBench.unstageFile.mock.calls as unknown[][]).map(([, file]) => file)).toEqual(['c.ts', 'b.ts']);
  });
});

describe('ChangesReviewPanel — merge conflicts', () => {
  /** A conflicted file's diff against HEAD, as main sends it. */
  const withMarkers = '--- a/both.txt\n+++ b/both.txt\n@@ -1 +1,5 @@\n+<<<<<<< HEAD\n ours\n+=======\n+theirs\n+>>>>>>> main\n';
  const resolved = '--- a/both.txt\n+++ b/both.txt\n@@ -1 +1 @@\n-ours\n+merged\n';
  const conflicted = () => entry('both.txt', { status: 'conflicted', conflict: 'UU' });

  function show(entries: GitStatusEntry[], diff: string) {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: diff });
    gitStatusStore.statusBySession = { [SID]: { entries, conflicts: 1 } };
    return render(ChangesReviewPanel, { sessionId: SID });
  }

  it('lists a conflicted file first, under Conflicts, opens it and says how it conflicts', async () => {
    const view = show([entry('a.ts'), conflicted(), entry('b.ts', { staged: true })], withMarkers);

    await waitFor(() => expect(diffText(view.container)).toContain('theirs'));
    expect(view.getByText('Conflicts')).toBeInTheDocument();
    const listed = [...view.container.querySelectorAll('[aria-label="Changed files"] [data-file-key]')].map((el) => el.getAttribute('data-file-key'));
    expect(listed).toEqual(['both.txt:false', 'b.ts:true', 'a.ts:false']);
    expect(view.getByText('Conflict: both modified')).toBeInTheDocument();
    expect(mockGroveBench.getFileDiff).toHaveBeenCalledWith(SID, 'both.txt', false, {});
  });

  it("won't mark it resolved while it still has conflict markers", async () => {
    const view = show([conflicted()], withMarkers);
    await waitFor(() => expect(diffText(view.container)).toContain('theirs'));

    const button = view.getByRole('button', { name: 'Mark resolved' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', expect.stringContaining('still has conflict markers'));
  });

  it('waits for its diff before it can be marked resolved', async () => {
    let send!: (diff: { kind: 'text'; patch: string }) => void;
    mockGroveBench.getFileDiff.mockImplementation(() => new Promise((r) => { send = r; }));
    gitStatusStore.statusBySession = { [SID]: { entries: [conflicted()] } };
    const view = render(ChangesReviewPanel, { sessionId: SID });

    const button = await view.findByRole('button', { name: 'Mark resolved' });
    expect(button).toBeDisabled();
    send({ kind: 'text', patch: resolved });
    await waitFor(() => expect(button).toBeEnabled());
  });

  it('waits for a new diff when the file it shows goes into conflict', async () => {
    let send!: (diff: { kind: 'text'; patch: string }) => void;
    mockGroveBench.getFileDiff
      .mockResolvedValueOnce({ kind: 'text', patch: resolved })
      .mockImplementation(() => new Promise((r) => { send = r; }));
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('both.txt')] } };
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(view.container)).toContain('merged'));

    // Same file key: its old diff, with no markers, is still on screen.
    gitStatusStore.statusBySession = { [SID]: { entries: [conflicted()] } };
    const button = await view.findByRole('button', { name: 'Mark resolved' });
    expect(button).toBeDisabled();
    send({ kind: 'text', patch: withMarkers });
    await waitFor(() => expect(diffText(view.container)).toContain('theirs'));
    expect(button).toBeDisabled();
  });

  it("shows the markers in amber, each side named for the merge under way", async () => {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: withMarkers });
    gitStatusStore.statusBySession = { [SID]: { entries: [conflicted()], operation: { kind: 'merge', branch: 'feat', incoming: 'main' } } };
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(view.container.querySelectorAll('[data-conflict-marker]')).toHaveLength(3));

    const sides = [...view.container.querySelectorAll('[data-conflict-side]')].map((el) => el.textContent);
    expect(sides).toEqual(['↓ feat, yours', '↑ coming in']);
  });

  it('only counts markers the conflict added, not lines HEAD already has', async () => {
    const view = show([conflicted()], '--- a/both.txt\n+++ b/both.txt\n@@ -1,2 +1,2 @@\n >>>>>>> fixture\n-ours\n+merged\n');
    await waitFor(() => expect(diffText(view.container)).toContain('merged'));

    expect(view.getByRole('button', { name: 'Mark resolved' })).toBeEnabled();
  });

  it('shows why main refused to mark it resolved', async () => {
    mockGroveBench.stageFile.mockRejectedValueOnce(new Error("Error invoking remote method 'file:stage': Error: both.txt still has conflict markers. Edit them out, then mark it resolved."));
    const view = show([conflicted()], resolved);
    await waitFor(() => expect(diffText(view.container)).toContain('merged'));

    await fireEvent.click(view.getByRole('button', { name: 'Mark resolved' }));
    expect(await view.findByRole('alert')).toHaveTextContent(/^both\.txt still has conflict markers\. Edit them out, then mark it resolved\.$/);
  });

  it('marks it resolved, by staging it, once the markers are gone', async () => {
    const view = show([conflicted()], resolved);
    await waitFor(() => expect(diffText(view.container)).toContain('merged'));

    const button = view.getByRole('button', { name: 'Mark resolved' });
    expect(button).toBeEnabled();
    await fireEvent.click(button);
    expect(mockGroveBench.stageFile).toHaveBeenCalledWith(SID, 'both.txt');
  });

  it('offers no Revert, which git would refuse, nor a plain Stage', async () => {
    const view = show([conflicted()], resolved);
    await waitFor(() => expect(diffText(view.container)).toContain('merged'));

    expect(view.queryByRole('button', { name: 'Revert' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Stage' })).toBeNull();
  });

  it('says in Committed that conflicts are resolved in Uncommitted', async () => {
    gitStatusStore.scopeBySession = { [SID]: { scope: 'branch' } };
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('both.txt')], conflicts: 1, operation: { kind: 'merge', branch: 'feat', incoming: 'main' } } };
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await tick();
    expect(view.getByRole('status')).toHaveTextContent('Merging main into feat. Resolve 1 conflict in Uncommitted, then commit.');
    expect(view.queryByRole('button', { name: 'Mark resolved' })).toBeNull();
  });
});

describe('ChangesReviewPanel — diff cache', () => {
  beforeEach(() => {
    reviewStore.clear(SID);
    localStorage.clear();
    gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } };
  });

  it('refetches a file that changed while it was not selected', async () => {
    const version: Record<string, number> = { 'src/d.ts': 1 };
    mockGroveBench.getFileDiff.mockImplementation(async (_sid, filePath) =>
      ({ kind: 'text' as const, patch: patch(`${filePath} v${version[filePath] ?? 1}`) }));
    const files = (dHash: string) => ['a', 'b', 'c', 'd'].map(n => entry(`src/${n}.ts`, { contentHash: n === 'd' ? dHash : n }));
    gitStatusStore.statusBySession = { [SID]: { entries: files('d1') } };
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    const row = (n: string) => container.querySelector(`[data-file-key="src/${n}.ts:false"]`)!;

    await fireEvent.click(row('d'));
    await waitFor(() => expect(diffText(container)).toContain('src/d.ts v1'));
    await fireEvent.click(row('a'));
    await waitFor(() => expect(diffText(container)).toContain('src/a.ts v1'));

    // The agent edits d.ts; the refresh reloads only a.ts and its neighbour.
    version['src/d.ts'] = 2;
    gitStatusStore.statusBySession = { [SID]: { entries: files('d2') } };
    await tick();
    await fireEvent.click(row('d'));

    await waitFor(() => expect(diffText(container)).toContain('src/d.ts v2'));
  });

  it('drops a reply for the previous scope that lands after the switch', async () => {
    let finishOld: ((v: { kind: 'text'; patch: string }) => void) | undefined;
    // The mock's declared type omits the fourth (options) argument.
    mockGroveBench.getFileDiff.mockImplementation(((_sid: string, filePath: string, _staged?: boolean, opts?: { base?: string }) => {
      const scope = opts?.base ? 'branch' : 'working';
      if (filePath === 'src/b.ts' && scope === 'working') return new Promise((res) => { finishOld = res; });
      return Promise.resolve({ kind: 'text' as const, patch: patch(`${filePath} ${scope}`) });
    }) as never);
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    const files = ['a', 'b', 'c', 'd', 'e'].map(n => entry(`src/${n}.ts`));
    gitStatusStore.statusBySession = { [SID]: { entries: files } };
    const { container, getByText } = render(ChangesReviewPanel, { sessionId: SID });
    const row = (n: string) => container.querySelector(`[data-file-key="src/${n}.ts:false"]`)!;
    // b.ts is fetched as a.ts's neighbour; move away while that is still out.
    await waitFor(() => expect(finishOld).toBeDefined());
    await fireEvent.click(row('e'));
    await waitFor(() => expect(diffText(container)).toContain('src/e.ts working'));

    mockGroveBench.getGitStatus.mockResolvedValue({ entries: files, baseRef: 'main' });
    await fireEvent.click(getByText('Committed'));
    // The other tab's list starts at its first file.
    await waitFor(() => expect(diffText(container)).toContain('src/a.ts branch'));
    finishOld!({ kind: 'text', patch: patch('src/b.ts working') });
    await tick();

    await fireEvent.click(row('b'));
    await waitFor(() => expect(diffText(container)).toContain('src/b.ts branch'));
    expect(diffText(container)).not.toContain('src/b.ts working');
  });
});

describe('ChangesReviewPanel — rendering cost', () => {
  beforeEach(() => {
    reviewStore.clear(SID);
    localStorage.clear();
    gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } };
  });

  it('does not redraw the diff when a status refresh brings back the same patch', async () => {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: hunkPatch() });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { contentHash: 'h1' })] } };
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('bar'));
    const calls = mockGroveBench.getFileDiff.mock.calls.length;
    highlights.count = 0;

    // Same file, same content, new objects (as every refresh returns).
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { contentHash: 'h1' })] } };
    await waitFor(() => expect(mockGroveBench.getFileDiff.mock.calls.length).toBeGreaterThan(calls));
    await new Promise((r) => setTimeout(r, 0));

    expect(highlights.count).toBe(0);
    expect(diffText(container)).toContain('bar');
  });

  it('fetches no diffs while hidden, and catches up when shown', async () => {
    mockGroveBench.getFileDiff.mockImplementation(async (_sid, filePath) => ({ kind: 'text' as const, patch: patch(`${filePath} now`) }));
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { contentHash: 'h1' })] } };
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('src/a.ts now'));

    messageStore.setActiveTab(SID, 'activity');
    await tick();
    mockGroveBench.getFileDiff.mockClear();
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { contentHash: 'h2' }), entry('src/b.ts')] } };
    await new Promise((r) => setTimeout(r, 0));
    expect(mockGroveBench.getFileDiff).not.toHaveBeenCalled();

    messageStore.setActiveTab(SID, 'changes');
    await waitFor(() => expect(mockGroveBench.getFileDiff).toHaveBeenCalledWith(SID, 'src/a.ts', false, {}));
  });
});

describe('ChangesReviewPanel with grove characters', () => {
  beforeEach(() => {
    store.sessions = [{ id: SID, branch: 'feat', repoPath: '/r', status: 'running' }] as any;
    gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } };
  });

  afterEach(() => {
    store.sessions = [];
    settingsStore.current.groveCharacters = true;
  });

  it("puts the conversation's agent on its bench above the empty message, typing while it works", async () => {
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    const { getByText, getByRole, findByRole, container } = render(ChangesReviewPanel, { sessionId: SID });
    expect(getByText('Working tree clean')).toBeInTheDocument();
    expect(getByRole('img', { name: 'Ready' })).toBeInTheDocument();
    expect(container.querySelector('[data-scenery="watering-can"]')).not.toBeNull();

    messageStore.setIsRunning(SID, true);
    expect(await findByRole('img', { name: 'Working' })).toBeInTheDocument();
    expect(getByText('Edits show up here as the agent makes them')).toBeInTheDocument();
    // The two tabs stay in the sidebar.
    expect(getByText('Committed')).toBeInTheDocument();
  });

  it('moves focus to the file the arrow keys select, so a screen reader reads it', async () => {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('first') });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { staged: true }), entry('src/b.ts')] } };
    const { getByRole, getByPlaceholderText } = render(ChangesReviewPanel, { sessionId: SID });

    const a = getByRole('button', { name: /^Modified, staged a\.ts src\// });
    const b = getByRole('button', { name: /^Modified b\.ts src\// });
    a.focus();
    await fireEvent.keyDown(a, { key: 'ArrowDown' });
    expect(b).toHaveFocus();
    expect(b).toHaveAttribute('aria-current', 'true');
    expect(a).not.toHaveAttribute('aria-current');

    // The filter box's matches have the arrow keys while they show.
    const filter = getByPlaceholderText('Filter files...');
    filter.focus();
    await fireEvent.input(filter, { target: { value: 'ts' } });
    await fireEvent.keyDown(filter, { key: 'ArrowUp' });
    expect(filter).toHaveFocus();
    expect(b).toHaveAttribute('aria-current', 'true');
  });

  it('keeps the file sidebar with nothing to list, so the first change does not move the layout', async () => {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('first') });
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    const { getByText, getByLabelText, queryByText, container } = render(ChangesReviewPanel, { sessionId: SID });

    const sidebar = getByLabelText('Changed files');
    expect(getByText('0 changes')).toBeInTheDocument();
    // The scene sits in the diff pane, next to the sidebar.
    expect(sidebar.contains(getByText('Working tree clean'))).toBe(false);
    expect(container.querySelector('[data-scenery="watering-can"]')).not.toBeNull();

    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')] } };
    await waitFor(() => expect(diffText(container)).toContain('first'));
    // Same sidebar element: it was not torn down and rebuilt.
    expect(getByLabelText('Changed files')).toBe(sidebar);
    expect(getByText('1 change')).toBeInTheDocument();
    expect(queryByText('Working tree clean')).toBeNull();
    expect(container.querySelector('[data-scenery="watering-can"]')).toBeNull();
  });

  it('shows only the message when grove characters are off', () => {
    settingsStore.current.groveCharacters = false;
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    const { getByText, queryByRole } = render(ChangesReviewPanel, { sessionId: SID });
    expect(getByText('Working tree clean')).toBeInTheDocument();
    expect(queryByRole('img', { name: 'Ready' })).toBeNull();
  });
});

describe('ChangesReviewPanel — commit and push errors', () => {
  afterEach(() => prStore.clear(SID));

  function renderStaged() {
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts', { staged: true })], stagedAs: ':staged a.ts' } };
    return render(ChangesReviewPanel, { sessionId: SID });
  }

  it.each([
    ['with the box still there', [entry('src/a.ts', { staged: true }), entry('src/b.ts', { staged: true })], 'Commit 2 files'],
    ['when nothing is staged any more', [], null],
  ])('says what changed when main refuses a commit, and shows the list as it is now, %s', async (_name, now, button) => {
    mockGroveBench.commit.mockImplementationOnce(() => {
      mockGroveBench.getGitStatus.mockResolvedValue({ entries: now });
      return Promise.reject(new Error("Error invoking remote method 'git:commit': Error: What is staged has changed."));
    });
    const { getByPlaceholderText, getByRole, findByText, queryByRole } = renderStaged();

    await fireEvent.input(getByPlaceholderText('Commit message…'), { target: { value: 'Fix it' } });
    await fireEvent.click(getByRole('button', { name: 'Commit 1 file' }));
    expect(await findByText('What is staged has changed.')).toBeInTheDocument();
    if (button) expect(getByRole('button', { name: button })).toBeInTheDocument();
    else expect(queryByRole('button', { name: /^Commit/ })).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(await findByText('What is staged has changed.')).toBeInTheDocument();
  });

  it('has the commit message after a reload, until it is committed', async () => {
    const saved = () => localStorage.getItem(`grove-bench:typed:${SID}`);
    const first = renderStaged();
    await fireEvent.input(first.getByPlaceholderText('Commit message…'), { target: { value: 'Fix it' } });
    cleanup();

    const { getByPlaceholderText, getByRole } = renderStaged();
    expect(getByPlaceholderText('Commit message…')).toHaveValue('Fix it');
    await fireEvent.click(getByRole('button', { name: 'Commit 1 file' }));
    await waitFor(() => expect(mockGroveBench.commit).toHaveBeenCalledWith(SID, 'Fix it', ':staged a.ts'));
    await waitFor(() => expect(saved()).toBeNull());
  });

  it('has no message left of a commit that ended with the panel gone, but keeps a new one', async () => {
    const box = (panel: ReturnType<typeof renderStaged>) => panel.getByPlaceholderText('Commit message…');
    /** Commit "Fix it", and close the panel before git is done. */
    async function commitAndLeave() {
      let done!: () => void;
      mockGroveBench.commit.mockImplementationOnce(() => new Promise((resolve) => { done = () => resolve(undefined); }));
      const panel = renderStaged();
      await fireEvent.input(box(panel), { target: { value: 'Fix it' } });
      await fireEvent.click(panel.getByRole('button', { name: 'Commit 1 file' }));
      cleanup();
      return async () => {
        done();
        await new Promise((r) => setTimeout(r, 50));
      };
    }
    let end = await commitAndLeave();
    await end();
    expect(box(renderStaged())).toHaveValue('');
    cleanup();

    // Open again by then: the message was still there, in case it failed.
    end = await commitAndLeave();
    let panel = renderStaged();
    expect(box(panel)).toHaveValue('Fix it');
    await end();
    expect(box(panel)).toHaveValue('');
    cleanup();

    end = await commitAndLeave();
    panel = renderStaged();
    await fireEvent.input(box(panel), { target: { value: 'The next one' } });
    await end();
    expect(box(panel)).toHaveValue('The next one');
    cleanup();
    expect(box(renderStaged())).toHaveValue('The next one');
  });

  it('counts the commit as one to push straight away, for the Branch tab and its merge', async () => {
    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: 'origin/feat', ahead: 1, behind: 0 });
    const { getByPlaceholderText, getByRole } = renderStaged();
    await fireEvent.input(getByPlaceholderText('Commit message…'), { target: { value: 'Fix it' } });
    await fireEvent.click(getByRole('button', { name: 'Commit 1 file' }));
    await waitFor(() => expect(prStore.getSync(SID).ahead).toBe(1));
  });

  it('commits but offers no push in a project with no remote', async () => {
    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: null, ahead: 0, behind: 0, unpublished: 'no-remote' });
    await prStore.readPosition(SID);
    try {
      const { getByPlaceholderText, getByRole } = renderStaged();
      await fireEvent.input(getByPlaceholderText('Commit message…'), { target: { value: 'Fix it' } });
      expect(getByRole('button', { name: 'Commit 1 file' })).toBeEnabled();
      expect(getByRole('button', { name: '& Push' })).toBeDisabled();
      expect(getByRole('button', { name: '& Push' }).title).toContain('Publish it from the Branch tab');
    } finally {
      prStore.clear(SID);
    }
  });

  it('hands a push that fails after a good commit to the status bar, not the commit box', async () => {
    mockGroveBench.push.mockRejectedValueOnce(new Error('! [rejected] feat -> feat (fetch first)'));
    const { getByPlaceholderText, getByRole, queryByText } = renderStaged();

    await fireEvent.input(getByPlaceholderText('Commit message…'), { target: { value: 'Fix it' } });
    await fireEvent.click(getByRole('button', { name: '& Push' }));

    await waitFor(() => expect(prStore.getPushError(SID)).toContain('rejected'));
    expect(mockGroveBench.commit).toHaveBeenCalledWith(SID, 'Fix it', ':staged a.ts');
    expect(queryByText(/rejected/)).toBeNull();
  });

  it('says what is still staged after a commit that was made, and pushes it all the same', async () => {
    mockGroveBench.push.mockClear();
    mockGroveBench.commit.mockResolvedValueOnce('The commit was made, but src/a.ts is still staged.');
    const { getByPlaceholderText, getByRole, findByText } = renderStaged();

    await fireEvent.input(getByPlaceholderText('Commit message…'), { target: { value: 'Fix it' } });
    await fireEvent.click(getByRole('button', { name: '& Push' }));
    expect(await findByText('The commit was made, but src/a.ts is still staged.')).toBeInTheDocument();
    expect(getByPlaceholderText('Commit message…')).toHaveValue('');
    await waitFor(() => expect(mockGroveBench.push).toHaveBeenCalledWith(SID));
  });

  it('drops a commit error once nothing is staged, so it cannot come back with the next file', async () => {
    mockGroveBench.commit.mockRejectedValueOnce(new Error('pre-commit hook failed'));
    const { getByPlaceholderText, getByRole, findByText, queryByText } = renderStaged();

    await fireEvent.input(getByPlaceholderText('Commit message…'), { target: { value: 'Fix it' } });
    await fireEvent.click(getByRole('button', { name: 'Commit 1 file' }));
    expect(await findByText('pre-commit hook failed')).toBeInTheDocument();

    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')] } };
    await tick();
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/b.ts', { staged: true })] } };
    await tick();

    expect(queryByText('pre-commit hook failed')).toBeNull();
  });
});

describe('ChangesReviewPanel: Committed and Uncommitted', () => {
  const both = (over: object = {}) => async (_id: string, opts?: { scope?: string }) => ({
    entries: [opts?.scope === 'branch' ? entry('src/done.ts') : entry('src/edited.ts')], baseRef: 'main', committed: 1, uncommitted: 1, ...over,
  });
  const shows = (container: HTMLElement, file: string) => container.querySelector(`[data-file-key="${file}:false"]`) !== null;

  beforeEach(() => {
    gitStatusStore.scopeBySession = {};
    store.sessions = [{ id: SID, branch: 'feat', repoPath: '/repo', status: 'running' }] as never;
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
  });

  it('opens on the one with something in it, and stays there as the counts change', async () => {
    mockGroveBench.getGitStatus.mockImplementation(async () => ({ entries: [entry('src/done.ts')], baseRef: 'main', committed: 1, uncommitted: 0 }));
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(view.getByRole('radio', { name: 'Committed · 1' })).toBeChecked());
    await waitFor(() => expect(shows(view.container, 'src/done.ts')).toBe(true));

    // The agent starts on something else, and undoes its commit.
    mockGroveBench.getGitStatus.mockImplementation(async () => ({ entries: [], baseRef: 'main', committed: 0, uncommitted: 3 }));
    await gitStatusStore.reload(SID);
    await view.findByText('Nothing committed on this branch vs main');
    expect(view.getByRole('radio', { name: 'Committed · 0' })).toBeChecked();
    expect(view.getByText('3 files are in Uncommitted')).toBeInTheDocument();

    // Opened again: decided again.
    messageStore.setActiveTab(SID, 'activity');
    await tick();
    messageStore.setActiveTab(SID, 'changes');
    await waitFor(() => expect(view.getByRole('radio', { name: 'Uncommitted · 3' })).toBeChecked());
  });

  it('never lists the files of the other tab while it switches', async () => {
    mockGroveBench.getGitStatus.mockImplementation(both());
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(shows(view.container, 'src/edited.ts')).toBe(true));

    let answer!: (v: { entries: GitStatusEntry[] }) => void;
    mockGroveBench.getGitStatus.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    await fireEvent.click(view.getByRole('radio', { name: 'Committed · 1' }));
    expect(shows(view.container, 'src/edited.ts')).toBe(false);
    expect(view.getByText('Loading changes…')).toBeInTheDocument();
    answer({ entries: [entry('src/done.ts')] });
    await waitFor(() => expect(shows(view.container, 'src/done.ts')).toBe(true));
  });

  describe('one commit', () => {
    const commits = [{ sha: 'b'.repeat(40), shortSha: 'bbbbbbb', subject: 'Second' }, { sha: 'a'.repeat(40), shortSha: 'aaaaaaa', subject: 'First' }];
    const git = async (_id: string, opts?: { scope?: string; commit?: string }) => {
      if (opts?.scope !== 'branch') return both()(_id, opts);
      const commit = commits.find((c) => c.sha === opts.commit)?.sha;
      return { ...(await both({ commits })(_id, opts)), ...(commit ? { commit, entries: [entry('src/second.ts')] } : {}) };
    };
    // jsdom lacks it, and bits-ui calls it on the highlighted option.
    Element.prototype.scrollIntoView ??= () => {};
    const pick = async (name: RegExp | string) => {
      const trigger = within(document.body).getByRole('combobox', { name: /^Commit shown/ });
      trigger.focus();
      await fireEvent.keyDown(trigger, { key: 'Enter' });
      const option = await waitFor(() => within(document.body).getByRole('option', { name }));
      await fireEvent.pointerMove(option);
      await fireEvent.keyDown(document.activeElement ?? option, { key: 'Enter' });
    };

    it('shows what it changed, from the picker under the tabs, and all of them again', async () => {
      mockGroveBench.getGitStatus.mockImplementation(git);
      prStore.prsBySession = { [SID]: [{ number: 7, url: 'u', state: 'OPEN', headRefName: 'feat', baseRefName: 'main' }] };
      const view = render(ChangesReviewPanel, { sessionId: SID });
      await waitFor(() => expect(shows(view.container, 'src/done.ts')).toBe(true));
      expect(view.getByRole('button', { name: /Review changes…/ })).toBeInTheDocument();

      await pick(/Second/);
      await waitFor(() => expect(shows(view.container, 'src/second.ts')).toBe(true));
      expect(shows(view.container, 'src/done.ts')).toBe(false);
      await waitFor(() => expect(mockGroveBench.getFileDiff).toHaveBeenCalledWith(SID, 'src/second.ts', false, { base: 'main', asPr: true, commit: commits[0].sha }));
      expect(view.getByRole('radio', { name: 'Committed · 1' })).toBeChecked();
      // Its lines aren't where the pull request has them.
      expect(view.queryByRole('button', { name: /Review changes…/ })).toBeNull();

      // Still there after a look at the other tab.
      await fireEvent.click(view.getByRole('radio', { name: 'Uncommitted · 1' }));
      await waitFor(() => expect(shows(view.container, 'src/edited.ts')).toBe(true));
      expect(view.queryByRole('combobox', { name: /^Commit shown/ })).toBeNull();
      await fireEvent.click(view.getByRole('radio', { name: 'Committed · 1' }));
      await waitFor(() => expect(shows(view.container, 'src/second.ts')).toBe(true));

      await pick('All commits');
      await waitFor(() => expect(shows(view.container, 'src/done.ts')).toBe(true));
      prStore.clear(SID);
    });

    it('goes back to all of them once the branch no longer has it', async () => {
      mockGroveBench.getGitStatus.mockImplementation(git);
      const view = render(ChangesReviewPanel, { sessionId: SID });
      await gitStatusStore.setCommit(SID, commits[0].sha);
      await waitFor(() => expect(shows(view.container, 'src/second.ts')).toBe(true));

      mockGroveBench.getGitStatus.mockImplementation(both({ commits: [commits[1], { ...commits[0], sha: 'c'.repeat(40) }] }));
      await gitStatusStore.reload(SID);
      await waitFor(() => expect(shows(view.container, 'src/done.ts')).toBe(true));
      expect(view.getByRole('combobox', { name: 'Commit shown: all commits' })).toHaveTextContent('All 2 commits');
      expect(gitStatusStore.getScope(SID).commit).toBeUndefined();
    });

    it('keeps it when git fails, and shows all of them for a file opened from the thread', async () => {
      mockGroveBench.getGitStatus.mockImplementation(git);
      const view = render(ChangesReviewPanel, { sessionId: SID });
      await gitStatusStore.setCommit(SID, commits[0].sha);
      mockGroveBench.getGitStatus.mockImplementation(async () => ({ entries: [], error: 'git is busy' }));
      await gitStatusStore.reload(SID);
      expect(await view.findByText('git is busy')).toBeInTheDocument();
      expect(gitStatusStore.getScope(SID).commit).toBe(commits[0].sha);

      mockGroveBench.getGitStatus.mockImplementation(async (id: string, opts?: { scope?: string; commit?: string }) => ({ ...(await git(id, opts)), changed: [{ filePath: 'src/done.ts', committed: true as const }] }));
      changesFocusStore.open(SID, { path: 'src/done.ts' });
      await waitFor(() => expect(view.container.querySelector('[data-file-key="src/done.ts:false"]')).toHaveAttribute('aria-current', 'true'));
      expect(gitStatusStore.getScope(SID)).toEqual({ scope: 'branch' });
      changesFocusStore.forget(SID);
    });

    it('offers no picker for a single commit', async () => {
      mockGroveBench.getGitStatus.mockImplementation(both({ commits: [commits[0]] }));
      const view = render(ChangesReviewPanel, { sessionId: SID });
      await fireEvent.click(await view.findByRole('radio', { name: 'Committed · 1' }));
      await waitFor(() => expect(shows(view.container, 'src/done.ts')).toBe(true));
      expect(view.queryByRole('combobox', { name: /^Commit shown/ })).toBeNull();
    });
  });

  it("says in Committed how many commits aren't pushed", async () => {
    mockGroveBench.getGitStatus.mockImplementation(both());
    prStore.syncBySession = { ...prStore.syncBySession, [SID]: { upstream: 'origin/feat', ahead: 2, behind: 0 } };
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(shows(view.container, 'src/edited.ts')).toBe(true));
    expect(view.queryByText('2 commits not pushed yet')).toBeNull();

    await fireEvent.click(view.getByRole('radio', { name: 'Committed · 1' }));
    expect(await view.findByText('2 commits not pushed yet')).toBeInTheDocument();
    prStore.syncBySession = { ...prStore.syncBySession, [SID]: { upstream: 'origin/feat', ahead: 1, behind: 0 } };
    expect(await view.findByText('1 commit not pushed yet')).toBeInTheDocument();
    prStore.clear(SID);
  });

  it('shows an image before and after the change of the tab', async () => {
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [entry('logo.png')], baseRef: 'main', committed: 1, uncommitted: 0 });
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'image', before: 'data:image/png;base64,AAAA', after: 'data:image/png;base64,BBBB' });
    const view = render(ChangesReviewPanel, { sessionId: SID });
    expect(await view.findByAltText('previous version')).toHaveAttribute('src', 'data:image/png;base64,AAAA');
    expect(view.getByAltText('current version')).toHaveAttribute('src', 'data:image/png;base64,BBBB');
    expect(mockGroveBench.getFileDiff).toHaveBeenCalledWith(SID, 'logo.png', false, { base: 'main' });
  });
});

describe('ChangesReviewPanel: a tab as its base and files change', () => {
  const pr = { number: 7, url: 'u', state: 'OPEN' as const, headRefName: 'feat', baseRefName: 'main' };
  beforeEach(() => {
    store.sessions = [{ id: SID, branch: 'feat', repoPath: '/repo', status: 'running' }] as never;
    gitStatusStore.scopeBySession = { [SID]: { scope: 'branch' } };
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('committed line') });
  });
  afterEach(() => prStore.clear(SID));

  it('keeps viewed marks when a pull request is opened, but not of a file that then differs', async () => {
    let files = [entry('a.ts', { contentHash: 'a' }), entry('b.ts', { contentHash: 'b' })];
    mockGroveBench.getGitStatus.mockImplementation(async () => ({ entries: files, baseRef: 'main', committed: 2, uncommitted: 0 }));
    await gitStatusStore.reload(SID);
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    const row = (f: string) => container.querySelector(`[data-file-key="${f}:false"]`);
    await waitFor(() => expect(diffText(container)).toContain('committed line'));
    await fireEvent.click(container.querySelector('input[type="checkbox"]')!);
    await fireEvent.click(container.querySelector('input[type="checkbox"]')!);
    expect(diffText(container)).toContain('2 of 2 viewed');

    prStore.prsBySession = { ...prStore.prsBySession, [SID]: [pr] };
    files = [entry('a.ts', { contentHash: 'a' }), entry('b.ts', { contentHash: 'b, compared as the pull request is' })];
    await gitStatusStore.reload(SID);
    expect(gitStatusStore.getStatus(SID)).toMatchObject({ base: 'main', asPr: true });
    await waitFor(() => expect(row('b.ts')).toHaveAttribute('data-changed-since-viewed', 'true'));
    expect(row('a.ts')).toHaveAttribute('data-viewed', 'true');
  });

  it('never puts lines read for one tab in the diff of the other', async () => {
    mockGroveBench.getGitStatus.mockImplementation(async () => ({ entries: [entry('src/a.ts', { contentHash: 'h' })], baseRef: 'main', committed: 1, uncommitted: 1 }));
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: hunkPatch() });
    let answer!: (v: { lines: string[] }) => void;
    mockGroveBench.getFileLines
      .mockReturnValueOnce(new Promise((r) => { answer = r; }))
      .mockResolvedValue({ lines: Array.from({ length: 30 }, (_, i) => `committed ${i + 1}`) });
    gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } };
    await gitStatusStore.reload(SID);
    const { container, getByRole } = render(ChangesReviewPanel, { sessionId: SID });
    const expand = () => waitFor(() => { const b = container.querySelector('[data-expander] button'); expect(b).not.toBeNull(); return b!; });
    await fireEvent.click(await expand());
    await fireEvent.click(getByRole('radio', { name: /^Committed/ }));
    await waitFor(() => expect(mockGroveBench.getFileDiff).toHaveBeenLastCalledWith(SID, 'src/a.ts', false, { base: 'main' }));
    await expand();

    answer({ lines: Array.from({ length: 30 }, (_, i) => `working ${i + 1}`) });
    await tick();
    await tick();
    expect(diffText(container)).not.toContain('working 1');
    await fireEvent.click(await expand());
    await waitFor(() => expect(diffText(container)).toContain('committed 1'));
    expect(diffText(container)).not.toContain('working 1');
  });

  it('reads, edits and deletes a comment whose file was committed since', async () => {
    reviewStore.addComment(SID, { filePath: 'gone.ts', side: 'new', startLine: 4, endLine: 4, snippet: 'gone();', body: 'Why this?', staged: false });
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    const { container, getByRole, queryByRole, queryByText, getByText } = render(ChangesReviewPanel, { sessionId: SID });
    const toggle = await waitFor(() => getByRole('button', { name: '1 not in this list' }));
    expect(queryByText('Why this?')).toBeNull();
    await fireEvent.click(toggle);
    expect(getByText('Why this?')).toBeInTheDocument();
    expect(container.querySelector('[data-review-comment]')).toHaveTextContent('gone.ts');
    expect(container.querySelector('[data-review-comment]')).toHaveTextContent('gone();');

    await fireEvent.click(getByRole('button', { name: 'edit' }));
    await fireEvent.input(getByRole('textbox', { name: 'Edit comment' }), { target: { value: 'Why still this?' } });
    await fireEvent.click(getByRole('button', { name: 'Save' }));
    expect(reviewStore.getComments(SID).map((c) => c.body)).toEqual(['Why still this?']);
    expect(getByText('Why still this?')).toBeInTheDocument();

    await fireEvent.click(toggle);
    expect(queryByText('Why still this?')).toBeNull();
    await fireEvent.click(toggle);
    await fireEvent.click(getByRole('button', { name: 'delete' }));
    expect(reviewStore.getComments(SID)).toEqual([]);
    expect(queryByRole('button', { name: /not in this list/ })).toBeNull();
  });

  it('reads the status once when it opens, however it is opened', async () => {
    vi.useFakeTimers();
    gitStatusStore.scopeBySession = {};
    try {
      messageStore.setActiveTab(SID, 'activity');
      render(ChangesReviewPanel, { sessionId: SID });
      await vi.advanceTimersByTimeAsync(2000);
      expect(mockGroveBench.getGitStatus).not.toHaveBeenCalled();
      openPanel(SID, 'changes');
      await vi.advanceTimersByTimeAsync(2000);
      expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(1);

      // At a file: that waits for the same read.
      messageStore.setActiveTab(SID, 'activity');
      await vi.advanceTimersByTimeAsync(2000);
      changesFocusStore.open(SID, { path: 'a.ts' });
      await vi.advanceTimersByTimeAsync(2000);
      expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      changesFocusStore.forget(SID);
    }
  });
});

describe('ChangesReviewPanel — reviewing the PR', () => {
  const BRANCH_CONTEXT = 'branch vs main';

  beforeEach(() => {
    localStorage.clear();
    reviewStore.clear(SID);
    gitStatusStore.scopeBySession = { [SID]: { scope: 'branch' } };
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')], base: 'main', baseRef: 'main' } };
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [entry('src/a.ts')], baseRef: 'main' });
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('new') });
    const pr = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'OPEN' as const, title: 'Add a thing' };
    prStore.prsBySession = { [SID]: [pr] };
    // A posted review refetches the PR list.
    mockGroveBench.getPrs.mockResolvedValue([pr]);
  });

  afterEach(() => {
    mockGroveBench.getPrs.mockResolvedValue([]);
    prStore.clear(SID);
  });

  function addComment(context: string | undefined, body: string) {
    reviewStore.addComment(SID, { filePath: 'src/a.ts', side: 'new', startLine: 1, endLine: 1, snippet: 'new', body, context });
  }

  it('approves with Committed\'s comments, then drops them and says so', async () => {
    addComment(BRANCH_CONTEXT, 'Rename this');
    addComment(undefined, 'Written in Uncommitted');
    mockGroveBench.submitPrReview.mockResolvedValueOnce({ url: 'https://github.com/o/r/pull/7#pullrequestreview-1', inline: 1, quoted: 0 });
    const { getByRole, findByText } = render(ChangesReviewPanel, { sessionId: SID });

    await fireEvent.click(getByRole('button', { name: /Review changes… \(1 comment\)/ }));
    expect(await findByText('Review PR #7')).toBeInTheDocument();
    await fireEvent.click(getByRole('radio', { name: 'Approve' }));
    await fireEvent.click(getByRole('button', { name: 'Submit review' }));

    await waitFor(() => expect(mockGroveBench.submitPrReview).toHaveBeenCalledWith(SID, {
      prNumber: 7,
      event: 'APPROVE',
      body: '',
      comments: [{ filePath: 'src/a.ts', side: 'new', startLine: 1, endLine: 1, snippet: 'new', body: 'Rename this' }],
    }));
    expect(await findByText(/Approved PR #7/)).toBeInTheDocument();
    expect(await findByText('1 line comment on its line')).toBeInTheDocument();
    expect(reviewStore.getComments(SID).map((c) => c.body)).toEqual(['Written in Uncommitted']);
  });

  it('opens on the summary, ready to type', async () => {
    const { getByRole, findByLabelText } = render(ChangesReviewPanel, { sessionId: SID });
    const open = getByRole('button', { name: /Review changes…/ });
    open.focus();
    await fireEvent.click(open);
    const summary = await findByLabelText('Summary');
    await waitFor(() => expect(summary).toHaveFocus());
  });

  it('only lets an author comment on their own PR, and a comment needs a summary', async () => {
    prStore.prsBySession = { [SID]: [{ number: 7, url: 'u', state: 'OPEN', viewerIsAuthor: true }] };
    const { getByRole, findByText, getByPlaceholderText } = render(ChangesReviewPanel, { sessionId: SID });

    await fireEvent.click(getByRole('button', { name: /Review changes…/ }));
    expect(await findByText(/This is your own PR/)).toBeInTheDocument();
    expect(getByRole('radio', { name: 'Approve' })).toBeDisabled();
    expect(getByRole('radio', { name: 'Request changes' })).toBeDisabled();

    const submit = getByRole('button', { name: 'Submit review' });
    expect(submit).toBeDisabled();
    await fireEvent.input(getByPlaceholderText(/What should the author know/), { target: { value: 'Self-review notes' } });
    expect(submit).toBeEnabled();
  });

  it('keeps the dialog open with GitHub\'s reason when it refuses', async () => {
    mockGroveBench.submitPrReview.mockRejectedValueOnce(new Error("Error invoking remote method 'pr:submitReview': Error: Can not approve your own pull request"));
    const { getByRole, findByText } = render(ChangesReviewPanel, { sessionId: SID });

    await fireEvent.click(getByRole('button', { name: /Review changes…/ }));
    await findByText('Review PR #7');
    await fireEvent.click(getByRole('radio', { name: 'Approve' }));
    await fireEvent.click(getByRole('button', { name: 'Submit review' }));

    expect(await findByText('Can not approve your own pull request')).toBeInTheDocument();
    expect(getByRole('button', { name: 'Submit review' })).toBeInTheDocument();
  });

  it('stays open, and can\'t be cancelled, until GitHub answers', async () => {
    let answer!: (v: { url: null; inline: number; quoted: number }) => void;
    mockGroveBench.submitPrReview.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const { getByRole, findByText, queryByText } = render(ChangesReviewPanel, { sessionId: SID });

    await fireEvent.click(getByRole('button', { name: /Review changes…/ }));
    await findByText('Review PR #7');
    await fireEvent.click(getByRole('radio', { name: 'Approve' }));
    await fireEvent.click(getByRole('button', { name: 'Submit review' }));

    expect(getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await tick();
    expect(queryByText('Review PR #7')).not.toBeNull();

    answer({ url: null, inline: 0, quoted: 0 });
    await waitFor(() => expect(queryByText('Review PR #7')).toBeNull());
    expect(await findByText(/Approved PR #7/)).toBeInTheDocument();
  });

  it('keeps the dialog, and what is written in it, when the PR is merged meanwhile', async () => {
    const { getByRole, findByText, getByLabelText, queryByText, queryByRole } = render(ChangesReviewPanel, { sessionId: SID });
    await fireEvent.click(getByRole('button', { name: /Review changes…/ }));
    await findByText('Review PR #7');
    await fireEvent.input(getByLabelText(/Summary/), { target: { value: 'Half a page of notes' } });
    prStore.prsBySession = { [SID]: [{ number: 7, url: 'u', state: 'MERGED' }] };
    await tick();
    expect(queryByText('Review PR #7')).not.toBeNull();
    expect(getByLabelText(/Summary/)).toHaveValue('Half a page of notes');
    await fireEvent.click(getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryByText('Review PR #7')).toBeNull());
    expect(queryByRole('button', { name: /Review changes…/ })).toBeNull();
  });

  it('offers no review in Uncommitted or for a PR that is no longer open', async () => {
    const { queryByRole, unmount } = render(ChangesReviewPanel, { sessionId: SID });
    expect(queryByRole('button', { name: /Review changes…/ })).not.toBeNull();
    unmount();

    gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } };
    const working = render(ChangesReviewPanel, { sessionId: SID });
    expect(working.queryByRole('button', { name: /Review changes…/ })).toBeNull();
    working.unmount();

    gitStatusStore.scopeBySession = { [SID]: { scope: 'branch' } };
    prStore.prsBySession = { [SID]: [{ number: 7, url: 'u', state: 'MERGED' }] };
    const merged = render(ChangesReviewPanel, { sessionId: SID });
    expect(merged.queryByRole('button', { name: /Review changes…/ })).toBeNull();
  });

  it('offers no review for a PR from a branch other than the one checked out', async () => {
    store.sessions = [{ id: SID, branch: 'feat/now', repoPath: '/repo', status: 'running' }] as never;
    prStore.prsBySession = { [SID]: [{ number: 7, url: 'u', state: 'OPEN', headRefName: 'feat/earlier' }] };
    const other = render(ChangesReviewPanel, { sessionId: SID });
    expect(other.queryByRole('button', { name: /Review changes…/ })).toBeNull();
    other.unmount();

    prStore.prsBySession = { [SID]: [
      { number: 7, url: 'u', state: 'OPEN', headRefName: 'feat/earlier' },
      { number: 9, url: 'u', state: 'OPEN', headRefName: 'feat/now', title: 'The current one' },
    ] };
    const current = render(ChangesReviewPanel, { sessionId: SID });
    expect(current.getByText('PR #9')).toBeInTheDocument();
    store.sessions = [];
  });

  it('offers to post batched comments to the PR from the review bar', async () => {
    addComment(BRANCH_CONTEXT, 'Rename this');
    const { findByRole, findByText } = render(ChangesReviewPanel, { sessionId: SID });
    await fireEvent.click(await findByRole('button', { name: 'Post to PR #7…' }));
    expect(await findByText('Review PR #7')).toBeInTheDocument();
  });
});

describe('ChangesReviewPanel — Markdown preview', () => {
  it('offers to read a changed Markdown file as it renders', async () => {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('# Plan') });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('docs/plan.md')] } };
    mockGroveBench.openWorktreeFile.mockResolvedValueOnce({ kind: 'markdown', content: '# Plan' });
    const { findByRole } = render(ChangesReviewPanel, { sessionId: SID });

    (await findByRole('button', { name: 'Preview' })).click();
    await waitFor(() => expect(mockGroveBench.openWorktreeFile).toHaveBeenCalledWith(SID, 'docs/plan.md'));
    await waitFor(() => expect(markdownPreviewStore).toMatchObject({ open: true, content: '# Plan', title: 'docs/plan.md' }));
    markdownPreviewStore.close();
  });

  it('says when the file is no longer there to read', async () => {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('# Plan') });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('docs/plan.md')] } };
    mockGroveBench.openWorktreeFile.mockResolvedValueOnce({ kind: 'missing' });
    const { findByRole } = render(ChangesReviewPanel, { sessionId: SID });

    const preview = await findByRole('button', { name: 'Preview' });
    await fireEvent.click(preview);
    await waitFor(() => expect(preview).toBeDisabled());
    expect(preview.title).toBe('docs/plan.md is no longer in the worktree');
  });

  // One file each, so the file checked is the one shown
  it.each([
    ['a deleted Markdown file', entry('old.md', { status: 'deleted' })],
    ['another type', entry('src/a.ts')],
  ])('doesn\'t offer it for %s', async (_what, file) => {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('x') });
    gitStatusStore.statusBySession = { [SID]: { entries: [file] } };
    const { container, queryByRole } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('x'));
    expect(queryByRole('button', { name: 'Preview' })).toBeNull();
  });
});

describe('ChangesReviewPanel — large diffs', () => {
  it('says a diff is too large to show instead of drawing it', async () => {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'tooLarge', bytes: 5 * 1024 * 1024 });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('big.log', { status: 'untracked' })] } };
    const { findByText } = render(ChangesReviewPanel, { sessionId: SID });
    expect(await findByText(/Too large to show here \(5\.0 MB\)/)).toBeInTheDocument();
  });

  it('says a diff git was stopped writing is over the limit', async () => {
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'tooLarge', bytes: 4 * 1024 * 1024, atLeast: true });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('big.log')] } };
    const { findByText } = render(ChangesReviewPanel, { sessionId: SID });
    expect(await findByText('Too large to show here (over 4.0 MB).')).toBeInTheDocument();
  });

  it('holds a long diff back until asked, then draws it', async () => {
    const body = Array.from({ length: 30 }, (_, i) => `+line ${i + 1}`).join('\n');
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: `--- a/big.ts\n+++ b/big.ts\n@@ -0,0 +1,30 @@\n${body}\n` });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('big.ts')] } };
    const { container, findByText, getByRole } = render(ChangesReviewPanel, { sessionId: SID });

    // The count is code lines; the hunk header isn't one.
    expect(await findByText(/Large diff \(30 lines/)).toBeInTheDocument();
    expect(diffText(container)).not.toContain('line 30');

    await fireEvent.click(getByRole('button', { name: 'Show diff' }));
    await waitFor(() => expect(diffText(container)).toContain('line 30'));
  });

  it('holds back a short diff with a huge line, such as minified code', async () => {
    const minified = 'x'.repeat(150_000);
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: `--- a/app.min.js\n+++ b/app.min.js\n@@ -1 +1 @@\n-old\n+${minified}\n` });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('app.min.js')] } };
    const { findByText } = render(ChangesReviewPanel, { sessionId: SID });
    expect(await findByText(`Large diff (2 lines, ${count(150_003)} characters)`, { exact: false })).toBeInTheDocument();
  });

  /** A turn that edits notes.txt twice: a small Edit, then a 30-line Write.
   *  Plain text, so no idle-time colouring runs to muddle the highlight count. */
  function editTurn() {
    const content = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    messageStore.messagesBySession[SID] = [
      { kind: 'user', id: 'm1', text: 'write it' },
      { kind: 'tool_call', id: 'e1', toolName: 'Edit', toolInput: { file_path: 'notes.txt', old_string: 'tiny old', new_string: 'tiny new' }, toolUseId: 't0', uuid: 'u0', pending: false },
      { kind: 'tool_call', id: 'w1', toolName: 'Write', toolInput: { file_path: 'notes.txt', content }, toolUseId: 't1', uuid: 'u1', pending: false },
      { kind: 'result', id: 'm2', subtype: 'success', isError: false },
    ] as any;
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('small') });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('notes.txt', { contentHash: 'h1' })] } };
  }

  it('holds a large edit back in Edit History until asked, and draws a small one', async () => {
    editTurn();
    const { container, findByRole, findByText } = render(ChangesReviewPanel, { sessionId: SID });

    await fireEvent.click(await findByRole('button', { name: '2 edits' }));
    expect(await findByText(/Large edit \(30 lines, \d[\d,]* characters of text\)/)).toBeInTheDocument();
    await waitFor(() => expect(diffText(container)).toContain('tiny new'));
    expect(diffText(container)).not.toContain('line 30');

    await fireEvent.click(await findByRole('button', { name: 'Show Write #2' }));
    await waitFor(() => expect(diffText(container)).toContain('line 30'));
  });

  it('draws a small change to a large file in Edit History at once', async () => {
    // ACP agents can send the whole file before and after. Large by text
    // here (60 lines, scaled), but the diff it makes is a few lines.
    const before = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const after = [...before];
    after[14] = 'the one changed line';
    editTurn();
    messageStore.messagesBySession[SID].splice(2, 1, {
      kind: 'tool_call', id: 'a1', toolName: 'edit', toolInput: {}, toolUseId: 't1', uuid: 'u1', pending: false,
      toolView: { kind: 'edit', path: 'notes.txt', edits: [{ oldText: before.join('\n'), newText: after.join('\n') }] },
    });
    const { container, findByRole, queryByText } = render(ChangesReviewPanel, { sessionId: SID });

    await fireEvent.click(await findByRole('button', { name: '2 edits' }));
    await waitFor(() => expect(diffText(container)).toContain('the one changed line'));
    expect(queryByText(/Large edit/)).toBeNull();
  });

  it('shows the old text, then the new, when an edit in Edit History has too many changes to work out', async () => {
    // The large edit's capped diffs give up, as if out of time; the small one's don't.
    vi.mocked(createPatch).mockImplementation(((...args: Parameters<typeof realCreatePatch>) =>
      Number.isFinite((args[5] as { timeout?: number } | undefined)?.timeout) && args[1].startsWith('old 0') ? undefined : realCreatePatch(...args)) as typeof createPatch);
    try {
      // Large by text here (120 lines, scaled), so it gets the capped diffs,
      // and past the size a replacement is always diffed at.
      const side = (word: string) => Array.from({ length: 60 }, (_, i) => `${word} ${i}`).join('\n');
      editTurn();
      messageStore.messagesBySession[SID].splice(2, 1, {
        kind: 'tool_call', id: 'b1', toolName: 'Edit', toolInput: { file_path: 'notes.txt', old_string: side('old'), new_string: side('new') }, toolUseId: 't1', uuid: 'u1', pending: false,
      });
      const { container, findByRole, findByText } = render(ChangesReviewPanel, { sessionId: SID });

      await fireEvent.click(await findByRole('button', { name: '2 edits' }));
      await fireEvent.click(await findByRole('button', { name: 'Show Edit #2' }));
      expect(await findByText(/Too many changes to compare line by line/)).toBeInTheDocument();
      expect(diffText(container)).toContain('old 14');
      expect(diffText(container)).toContain('new 14');
    } finally {
      vi.mocked(createPatch).mockImplementation(realCreatePatch);
    }
  });

  it('compares an edit in Edit History line by line once asked, when the quick try gave up', async () => {
    // Only the small edit's quick try (50 ms at most) gives up.
    vi.mocked(createPatch).mockImplementation(((...args: Parameters<typeof realCreatePatch>) =>
      ((args[5] as { timeout?: number } | undefined)?.timeout ?? Infinity) <= 50 && args[1].startsWith('tiny old') ? undefined : realCreatePatch(...args)) as typeof createPatch);
    try {
      editTurn();
      // One line, but past the 5,000 characters a replacement is always diffed at.
      const pad = ' '.repeat(5000);
      messageStore.messagesBySession[SID].splice(1, 1, {
        kind: 'tool_call', id: 'e1', toolName: 'Edit', toolInput: { file_path: 'notes.txt', old_string: `tiny old${pad}`, new_string: `tiny new${pad}` }, toolUseId: 't0', uuid: 'u0', pending: false,
      });
      const { container, findByRole, findByText, queryByText } = render(ChangesReviewPanel, { sessionId: SID });

      await fireEvent.click(await findByRole('button', { name: '2 edits' }));
      expect(await findByText(/Too many changes to compare line by line without a pause/)).toBeInTheDocument();
      await fireEvent.click(await findByRole('button', { name: 'Compare Edit #1 line by line' }));
      await waitFor(() => expect(queryByText(/Too many changes/)).toBeNull());
      expect(diffText(container)).toContain('tiny new');
    } finally {
      vi.mocked(createPatch).mockImplementation(realCreatePatch);
    }
  });

  it('does not redraw shown edits when a status refresh brings back the same file', async () => {
    editTurn();
    const { container, findByRole } = render(ChangesReviewPanel, { sessionId: SID });
    await fireEvent.click(await findByRole('button', { name: '2 edits' }));
    await fireEvent.click(await findByRole('button', { name: 'Show Write #2' }));
    await waitFor(() => expect(diffText(container)).toContain('line 30'));
    const calls = mockGroveBench.getFileDiff.mock.calls.length;
    highlights.count = 0;

    // Same file, same content, a new entry object (as every refresh returns).
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('notes.txt', { contentHash: 'h1' })] } };
    await waitFor(() => expect(mockGroveBench.getFileDiff.mock.calls.length).toBeGreaterThan(calls));
    await new Promise((r) => setTimeout(r, 0));

    expect(highlights.count).toBe(0);
    expect(diffText(container)).toContain('line 30');
  });

  it('asks again after switching to another comparison', async () => {
    const body = Array.from({ length: 30 }, (_, i) => `+line ${i + 1}`).join('\n');
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: `--- a/big.ts\n+++ b/big.ts\n@@ -0,0 +1,30 @@\n${body}\n` });
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [entry('big.ts')], baseRef: 'main' });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('big.ts')] } };
    const { container, findByRole } = render(ChangesReviewPanel, { sessionId: SID });
    await fireEvent.click(await findByRole('button', { name: 'Show diff' }));
    await waitFor(() => expect(diffText(container)).toContain('line 30'));

    void gitStatusStore.setScope(SID, 'branch');
    expect(await findByRole('button', { name: 'Show diff' })).toBeInTheDocument();
    expect(diffText(container)).not.toContain('line 30');
  });
});

// Started by the agent or in a terminal: the tab says what is under way and
// how to finish it (GitOperationNotice).
describe('ChangesReviewPanel: a merge or rebase stopped part way', () => {
  const MERGE = { kind: 'merge' as const, incoming: 'main', branch: 'feat', message: "Merge branch 'main' into feat" };

  it('shows it across the tab, with no commit box during a rebase', async () => {
    gitStatusStore.statusBySession = {
      [SID]: { entries: [entry('src/a.ts', { staged: true })], operation: { kind: 'rebase', branch: 'feat', incoming: 'main', step: 1, total: 2 } },
    };
    const { getByRole, queryByRole } = render(ChangesReviewPanel, { sessionId: SID });
    await tick();

    expect(getByRole('status')).toHaveTextContent('Rebasing feat onto main, step 1 of 2. All conflicts resolved: continue the rebase.');
    // Continue keeps the commit's own message: a commit here would add another.
    expect(queryByRole('button', { name: /^Commit/ })).toBeNull();
  });

  it("fills in git's merge message once, and holds Commit while conflicts remain", async () => {
    gitStatusStore.statusBySession = {
      [SID]: { entries: [entry('src/a.ts', { status: 'conflicted', conflict: 'UU' }), entry('src/b.ts', { staged: true })], conflicts: 1, operation: MERGE },
    };
    const { getByRole, getByPlaceholderText } = render(ChangesReviewPanel, { sessionId: SID });
    await tick();

    const message = getByPlaceholderText('Commit message…') as HTMLTextAreaElement;
    expect(message.value).toBe("Merge branch 'main' into feat");
    // Filled in again after a reload, if the merge is still there: not saved.
    expect(localStorage.getItem(`grove-bench:typed:${SID}`)).toBeNull();
    const commit = getByRole('button', { name: 'Commit 1 file' });
    expect(commit).toBeDisabled();
    expect(commit).toHaveAttribute('title', 'Mark each conflict resolved first');
    // A conflict isn't a file the commit leaves out: it can't be made yet.
    expect(message.closest('div.border-t')!.textContent).not.toContain('not staged');
    // Nor does Ctrl+Enter commit it.
    await fireEvent.keyDown(message, { key: 'Enter', ctrlKey: true });
    expect(mockGroveBench.commit).not.toHaveBeenCalled();

    // Resolved: the commit finishes the merge. A message the user cleared stays cleared.
    message.value = '';
    message.dispatchEvent(new Event('input'));
    gitStatusStore.statusBySession = {
      [SID]: { entries: [entry('src/a.ts', { staged: true }), entry('src/b.ts', { staged: true })], operation: MERGE },
    };
    await tick();
    expect(message.value).toBe('');
    expect(getByRole('button', { name: 'Commit 2 files' })).not.toHaveAttribute('title');
  });

  it('commits a merge whose conflicts all went your way, with nothing staged', async () => {
    gitStatusStore.statusBySession = { [SID]: { entries: [], operation: MERGE } };
    const { findByRole } = render(ChangesReviewPanel, { sessionId: SID });

    await fireEvent.click(await findByRole('button', { name: 'Commit merge' }));
    expect(mockGroveBench.commit).toHaveBeenCalledWith(SID, "Merge branch 'main' into feat", '');
  });

  it('says what a merge commit leaves out, and offers none in Committed or from a status that failed', async () => {
    // Marked resolved, then unstaged: the commit would take HEAD's version.
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('base.txt'), entry('notes.md', { status: 'untracked' })], operation: MERGE } };
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await tick();
    expect(view.getByRole('button', { name: 'Commit merge' })).toBeEnabled();
    expect(view.container.textContent).toContain('2 files not staged: the merge commit leaves them out.');
    cleanup();

    // A status that failed lists nothing, conflicts included (and main sends
    // no operation with it).
    gitStatusStore.statusBySession = { [SID]: { entries: [], error: 'index.lock exists' } };
    const failed = render(ChangesReviewPanel, { sessionId: SID });
    await tick();
    expect(failed.queryByRole('button', { name: /^Commit/ })).toBeNull();
    cleanup();

    // Committed lists what the commits changed, not what the next one takes.
    gitStatusStore.scopeBySession = { [SID]: { scope: 'branch' } };
    gitStatusStore.statusBySession = { [SID]: { entries: [], scopeError: 'No merge base with main', operation: MERGE } };
    const branch = render(ChangesReviewPanel, { sessionId: SID });
    await tick();
    expect(branch.queryByRole('button', { name: 'Commit merge' })).toBeNull();
  });

  it('keeps the reason a Continue stopped at the next step', async () => {
    const rebase = (step: number) => ({ kind: 'rebase' as const, branch: 'feat', incoming: 'main', step, total: 3 });
    gitStatusStore.statusBySession = { [SID]: { entries: [], operation: rebase(1) } };
    // It moved on, then git stopped at step 2 (an exec line failed, say).
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [], operation: rebase(2) });
    mockGroveBench.continueGitOperation.mockRejectedValueOnce(new Error('exec npm test failed'));
    const { findByRole, getByRole } = render(ChangesReviewPanel, { sessionId: SID });

    await fireEvent.click(await findByRole('button', { name: 'Continue rebase' }));
    await waitFor(() => expect(getByRole('status')).toHaveTextContent('step 2 of 3'));
    await new Promise((r) => setTimeout(r, 200));
    expect(getByRole('alert')).toHaveTextContent('exec npm test failed');
  });

  it("takes git's message out when the merge ends some other way, unless it was edited", async () => {
    const staged = [entry('src/b.ts', { staged: true })];
    gitStatusStore.statusBySession = { [SID]: { entries: staged, operation: MERGE } };
    const { getByPlaceholderText } = render(ChangesReviewPanel, { sessionId: SID });
    // Asked for each time: the box goes while a status lists nothing staged.
    const message = () => getByPlaceholderText('Commit message…') as HTMLTextAreaElement;
    await tick();
    expect(message().value).toBe("Merge branch 'main' into feat");

    // Cleared by the user, it stays cleared through a status that failed.
    message().value = '';
    message().dispatchEvent(new Event('input'));
    gitStatusStore.statusBySession = { [SID]: { entries: [], error: 'index.lock exists' } };
    await tick();
    gitStatusStore.statusBySession = { [SID]: { entries: staged, operation: MERGE } };
    await tick();
    expect(message().value).toBe('');
    message().value = "Merge branch 'main' into feat";
    message().dispatchEvent(new Event('input'));

    // Aborted: the next commit isn't a merge.
    gitStatusStore.statusBySession = { [SID]: { entries: staged } };
    await tick();
    expect(message().value).toBe('');

    gitStatusStore.statusBySession = { [SID]: { entries: staged, operation: { ...MERGE, incoming: 'dev' } } };
    await tick();
    message().value = "Merge branch 'main' into feat, by hand";
    message().dispatchEvent(new Event('input'));
    gitStatusStore.statusBySession = { [SID]: { entries: staged } };
    await tick();
    expect(message().value).toBe("Merge branch 'main' into feat, by hand");
  });
});

describe('ChangesReviewPanel: before and when the status is read', () => {
  it('says it is loading until the first status is read, not that the tree is clean', async () => {
    let answer: ((r: { entries: GitStatusEntry[] }) => void) | undefined;
    mockGroveBench.getGitStatus.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    messageStore.setIsRunning(SID, true);
    const { getByText, queryByText, findByText } = render(ChangesReviewPanel, { sessionId: SID });
    void gitStatusStore.refresh(SID);
    await tick();

    expect(getByText('Loading changes…')).toBeInTheDocument();
    expect(queryByText('Working tree clean')).toBeNull();
    // Nor that edits are on their way: nothing is known yet.
    expect(queryByText('Edits show up here as the agent makes them')).toBeNull();

    answer!({ entries: [] });
    expect(await findByText('Working tree clean')).toBeInTheDocument();
  });

  it("shows why git couldn't read the status, and Try again reads it again", async () => {
    gitStatusStore.statusBySession = { [SID]: { entries: [], error: 'fatal: not a git repository' } };
    const { getByText, getByRole, queryByText, findByText } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(getByRole('button', { name: 'Try again' })).toBeInTheDocument());

    expect(getByText("Couldn't read the changes")).toBeInTheDocument();
    expect(getByText('fatal: not a git repository')).toBeInTheDocument();
    expect(queryByText('Working tree clean')).toBeNull();

    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [] });
    await fireEvent.click(getByRole('button', { name: 'Try again' }));
    expect(await findByText('Working tree clean')).toBeInTheDocument();
    expect(queryByText('fatal: not a git repository')).toBeNull();
  });

  it('says why when the first read fails outright, rather than loading for good', async () => {
    mockGroveBench.getGitStatus.mockRejectedValueOnce(new Error("Error invoking remote method 'git:status': Error: process host restarting"));
    const { findByText } = render(ChangesReviewPanel, { sessionId: SID });
    await gitStatusStore.refresh(SID);
    expect(await findByText('process host restarting')).toBeInTheDocument();
  });
});

describe('ChangesReviewPanel: a file diff on its way, or failed', () => {
  it("says the diff is loading on its first read, not that there's none", async () => {
    let answer: ((r: { kind: 'text'; patch: string }) => void) | undefined;
    mockGroveBench.getFileDiff.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')] } };
    const { container, findByText, queryByText } = render(ChangesReviewPanel, { sessionId: SID });

    expect(await findByText('Loading diff…')).toBeInTheDocument();
    expect(queryByText('No diff available')).toBeNull();
    answer!({ kind: 'text', patch: patch('first') });
    await waitFor(() => expect(diffText(container)).toContain('first'));
    expect(queryByText('Loading diff…')).toBeNull();
  });

  it("says why a diff couldn't be read, and Try again reads it", async () => {
    mockGroveBench.getFileDiff
      .mockRejectedValueOnce(new Error("Error invoking remote method 'git:fileDiff': Error: git timed out"))
      .mockResolvedValue({ kind: 'text', patch: patch('second') });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')] } };
    const { container, findByText, getByRole, queryByText } = render(ChangesReviewPanel, { sessionId: SID });

    expect(await findByText("Couldn't load the diff: git timed out")).toBeInTheDocument();
    expect(queryByText('No diff available')).toBeNull();
    await fireEvent.click(getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(diffText(container)).toContain('second'));
    expect(queryByText(/Couldn't load the diff/)).toBeNull();
  });
});

describe('ChangesReviewPanel: a neighbour whose diff failed to load', () => {
  it('reads it again when selected, rather than showing the old failure', async () => {
    let bFailed = false;
    mockGroveBench.getFileDiff.mockImplementation(async (_sid: string, filePath: string) => {
      if (filePath === 'src/b.ts' && !bFailed) {
        bFailed = true;
        throw new Error('git lock held');
      }
      return { kind: 'text', patch: patch(filePath === 'src/b.ts' ? 'bee' : 'ay') };
    });
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts'), entry('src/b.ts')] } };
    const { container, queryByText } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('ay'));
    // b.ts, next to the selected file, was read ahead of time and failed.
    await waitFor(() => expect(bFailed).toBe(true));

    await fireEvent.click(container.querySelector('[data-file-key="src/b.ts:false"]')!);
    await waitFor(() => expect(diffText(container)).toContain('bee'));
    expect(queryByText(/Couldn't load the diff/)).toBeNull();
  });
});

describe('ChangesReviewPanel with linked projects', () => {
  const LINKED = '/code/billing';
  beforeEach(() => {
    store.repos = ['/code/app', LINKED];
    store.sessions = [{ id: SID, branch: 'fix-login', repoPath: '/code/app', status: 'running', linkedRepos: [LINKED] }];
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/own.ts')] } };
  });
  afterEach(() => {
    store.repos = [];
    reviewStore.clear(SID);
  });

  it("switches to a linked project's changes, read only, from its worktree", async () => {
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    mockGroveBench.getGitStatus.mockImplementation(async (_id: string, opts?: { linkedRepo?: string }) => (
      opts?.linkedRepo ? { entries: [entry('lib/pay.ts', { contentHash: 'p1' })], baseRef: 'main', committed: 1, uncommitted: 0 } : { entries: [entry('src/own.ts')] }
    ));
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('linked line') });
    const view = render(ChangesReviewPanel, { sessionId: SID });

    const switcher = await view.findByTestId('changes-project-switch');
    await fireEvent.click(within(switcher).getByText('billing'));

    // On the tab with something in it, as the thread's own project does.
    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith(SID, { scope: 'branch', base: 'main', linkedRepo: LINKED, waiting: true }));
    await waitFor(() => expect(view.container.querySelector('[data-file-key="lib/pay.ts:false"]')).not.toBeNull());
    expect(view.getByRole('radio', { name: 'Committed · 1' })).toBeChecked();
    await waitFor(() => expect(diffText(view.container)).toContain('linked line'));
    expect(mockGroveBench.getFileDiff).toHaveBeenCalledWith(SID, 'lib/pay.ts', false, { base: 'main', linkedRepo: LINKED });
    expect(view.getByTestId('linked-changes-note')).toHaveTextContent('To push billing or open its pull request, go to Branch. To stage, revert or commit there, ask the agent.');
    // The thread's own files aren't listed, and nothing can be staged or reverted.
    expect(view.container.querySelector('[data-file-key="src/own.ts:false"]')).toBeNull();
    expect(view.queryByRole('button', { name: 'Stage' })).toBeNull();
    expect(view.queryByText('Revert')).toBeNull();

    // Back to the thread's own project.
    await fireEvent.click(within(switcher).getByText('app'));
    await waitFor(() => expect(view.container.querySelector('[data-file-key="src/own.ts:false"]')).not.toBeNull());
  });

  it("says whose files a comment there is on by the project's folder, and keeps it shown when one of the same name is added", async () => {
    mockGroveBench.getGitStatus.mockImplementation(async () => ({ entries: [entry('src/a.ts')], baseRef: 'main', committed: 0, uncommitted: 1 }));
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: patch('linked line') });
    reviewStore.addComment(linkedReviewKey(SID, LINKED), { filePath: 'src/a.ts', side: 'new', startLine: 1, endLine: 1, snippet: 'new', body: 'Rename this', staged: false,
      context: "in billing (the project at /code/billing), in this thread's worktree of it, uncommitted" });
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await fireEvent.click(within(await view.findByTestId('changes-project-switch')).getByText('billing'));
    await view.findByText('Rename this', {}, { timeout: 5000 });

    store.setLinkedRepos(SID, [LINKED, '/play/billing']);
    await fireEvent.click(await view.findByText('code/billing'));
    expect(view.getByText('Rename this')).toBeInTheDocument();
    reviewStore.clear(linkedReviewKey(SID, LINKED));
    gitStatusStore.clear(SID);
    linkedStore.forget(SID);
  });

  it("compares against the linked branch's PR base once its status is read", async () => {
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    mockGroveBench.getGitStatus.mockImplementation(async (_id: string, opts?: { linkedRepo?: string; base?: string }) => (
      opts?.linkedRepo ? { entries: [entry('lib/pay.ts')], baseRef: opts.base, committed: 1, uncommitted: 0 } : { entries: [entry('src/own.ts')] }
    ));
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await fireEvent.click(within(await view.findByTestId('changes-project-switch')).getByText('billing'));
    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith(SID, { scope: 'branch', base: 'main', linkedRepo: LINKED, waiting: true }));

    // The branch's PR into develop arrives after the first read.
    mockGroveBench.getLinkedStatus.mockResolvedValue([{
      repoPath: LINKED, path: '/wt/billing', branch: 'fix-login', uncommitted: 0, sync: null, base: 'main', unmerged: 0, loose: 0,
    }]);
    await linkedStore.refresh(SID);
    prStore.prsBySession = { [checkoutId(SID, LINKED)]: [{ number: 9, url: 'u', state: 'OPEN', headRefName: 'fix-login', baseRefName: 'develop' }] };
    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith(SID, { scope: 'branch', base: 'develop', asPr: true, linkedRepo: LINKED, waiting: true }));
    mockGroveBench.getLinkedStatus.mockReset();
    mockGroveBench.getLinkedStatus.mockResolvedValue([]);
    linkedStore.forget(SID);
  });

  it("keeps the tab picked for it, until the thread is closed", async () => {
    mockGroveBench.getGitStatus.mockImplementation(async (_id: string, opts?: { scope?: string; linkedRepo?: string }) => (
      { entries: [entry(opts?.linkedRepo ? `lib/${opts.scope}.ts` : 'src/own.ts')], baseRef: 'main', committed: 1, uncommitted: 1 }
    ));
    const view = render(ChangesReviewPanel, { sessionId: SID });
    const switcher = await view.findByTestId('changes-project-switch');
    const lists = (f: string) => waitFor(() => expect(view.container.querySelector(`[data-file-key="${f}:false"]`)).not.toBeNull());
    await fireEvent.click(within(switcher).getByText('billing'));
    await lists('lib/working.ts');
    await fireEvent.click(view.getByRole('radio', { name: 'Committed · 1' }));
    await lists('lib/branch.ts');

    await fireEvent.click(within(switcher).getByText('app'));
    await lists('src/own.ts');
    await fireEvent.click(within(switcher).getByText('billing'));
    await lists('lib/branch.ts');
    expect(view.getByRole('radio', { name: 'Committed · 1' })).toBeChecked();

    const linked = checkoutId(SID, LINKED);
    gitStatusStore.clear(SID);
    expect(gitStatusStore.getScope(linked)).toEqual({ scope: 'working', auto: true });
    expect(gitStatusStore.hasStatus(linked)).toBe(false);
    linkedStore.forget(SID);
  });

  it("shows no switch for a thread with no linked projects", async () => {
    store.sessions = [{ id: SID, branch: 'fix-login', repoPath: '/code/app', status: 'running' }];
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await tick();
    expect(view.queryByTestId('changes-project-switch')).toBeNull();
  });
});

describe('ChangesReviewPanel — opened at a file from the thread', () => {
  const selected = (container: HTMLElement, key: string) =>
    container.querySelector(`[data-file-key="${key}"]`)?.className.includes('border-primary') ?? false;
  /** "open in Changes" clicked in the Thread tab. */
  function openFromThread(where: { path: string; linkedRepo?: string }) {
    messageStore.setActiveTab(SID, 'activity');
    changesFocusStore.open(SID, where);
  }
  const back = (container: HTMLElement) => within(container).queryByRole('button', { name: /Back to the thread/ });

  beforeEach(() => {
    gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } };
    mockGroveBench.getFileDiff.mockImplementation(async (_sid, filePath) =>
      ({ kind: 'text' as const, patch: patch(`content of ${filePath}`) }));
  });
  afterEach(() => changesFocusStore.forget(SID));

  it('reads the list again and selects the file, not the first in the list', async () => {
    // The list from before the edit doesn't have it yet.
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')] } };
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [entry('src/a.ts'), entry('src/b.ts')] });
    openFromThread({ path: 'src/b.ts' });

    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(selected(container, 'src/b.ts:false')).toBe(true));
    expect(selected(container, 'src/a.ts:false')).toBe(false);
    await waitFor(() => expect(diffText(container)).toContain('content of src/b.ts'));
    expect(SID in changesFocusStore.requested).toBe(false);
    // It's there: no need for the other tab.
    expect(gitStatusStore.getScope(SID).scope).toBe('working');
  });

  it('selects it in a panel that was open already', async () => {
    const entries = [entry('src/a.ts'), entry('src/b.ts')];
    gitStatusStore.statusBySession = { [SID]: { entries } };
    mockGroveBench.getGitStatus.mockResolvedValue({ entries });
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(container)).toContain('content of src/a.ts'));

    changesFocusStore.open(SID, { path: 'src/b.ts' });
    await waitFor(() => expect(selected(container, 'src/b.ts:false')).toBe(true));
  });

  /** Both tabs' lists, and the files either has. */
  const inTabs = (committed: string[], uncommitted: string[]) => async (_sid: string, opts?: { scope?: string }) => ({
    entries: (opts?.scope === 'branch' ? committed : uncommitted).map((f) => entry(f)),
    changed: [...new Set([...committed, ...uncommitted])].map((filePath) => ({
      filePath, ...(committed.includes(filePath) ? { committed: true as const } : {}), ...(uncommitted.includes(filePath) ? { uncommitted: true as const } : {}),
    })),
    committed: committed.length, uncommitted: uncommitted.length, baseRef: 'main',
  });

  it('shows the tab that has it, whichever you chose', async () => {
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    mockGroveBench.getGitStatus.mockImplementation(inTabs(['src/a.ts', 'src/done.ts', 'src/both.ts'], ['src/a.ts', 'src/both.ts']));
    openFromThread({ path: 'src/done.ts' });
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(selected(container, 'src/done.ts:false')).toBe(true));
    expect(gitStatusStore.getScope(SID).scope).toBe('branch');

    // In both: an edit's newest changes are the uncommitted ones.
    openFromThread({ path: 'src/both.ts' });
    await waitFor(() => expect(selected(container, 'src/both.ts:false')).toBe(true));
    expect(gitStatusStore.getScope(SID).scope).toBe('working');

    // A comment on the pull request is about its commits.
    messageStore.setActiveTab(SID, 'pr');
    changesFocusStore.open(SID, { path: 'src/both.ts' });
    await waitFor(() => expect(gitStatusStore.getScope(SID).scope).toBe('branch'));
    await waitFor(() => expect(selected(container, 'src/both.ts:false')).toBe(true));
  });

  it('finds the file though another read starts while it looks', async () => {
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    const answers: (() => void)[] = [];
    const now = inTabs(['src/done.ts'], ['src/a.ts']);
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')], scope: 'working', base: 'main' } };
    mockGroveBench.getGitStatus.mockImplementation((id: string, opts?: { scope?: string }) => new Promise((r) => { answers.push(() => r(now(id, opts))); }));
    openFromThread({ path: 'src/done.ts' });
    const { container } = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(answers).toHaveLength(1));
    void gitStatusStore.reload(SID); // the agent changed something
    await waitFor(() => expect(answers).toHaveLength(2));
    // In the order they were asked, and any read these lead to at once.
    answers[0]();
    await waitFor(() => expect(answers).toHaveLength(3));
    answers[1]();
    answers[2]();
    await waitFor(() => expect(selected(container, 'src/done.ts:false')).toBe(true));
    expect(changesFocusStore.notFound[SID]).toBeUndefined();
  });

  it("says when the file isn't changed, and stops looking for it", async () => {
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    gitStatusStore.scopeBySession = { [SID]: { scope: 'branch' } };
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')], baseRef: 'main' } };
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [entry('src/a.ts')], baseRef: 'main' });
    openFromThread({ path: 'notes.md' });

    const view = render(ChangesReviewPanel, { sessionId: SID });
    expect(await view.findByText("notes.md isn't among these changes")).toHaveAttribute('role', 'status');
    expect(SID in changesFocusStore.requested).toBe(false);
    await view.findByRole('button', { name: /Back to the thread/ });

    // You pick a file; the agent then edits notes.md, and the list has it.
    await waitFor(() => expect(diffText(view.container)).toContain('content of src/a.ts'));
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('notes.md'), entry('src/a.ts')], base: 'main', baseRef: 'main' } };
    await tick();
    await tick();
    expect(selected(view.container, 'src/a.ts:false')).toBe(true);
    expect(selected(view.container, 'notes.md:false')).toBe(false);
  });

  it('leaves the tab as it is when neither has the file', async () => {
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    mockGroveBench.getGitStatus.mockImplementation(inTabs(['src/a.ts'], ['src/b.ts']));
    openFromThread({ path: '.env' });
    render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(changesFocusStore.notFound[SID]).toBe('.env'));
    expect(gitStatusStore.getScope(SID).scope).toBe('working');
    expect(mockGroveBench.getGitStatus).not.toHaveBeenCalledWith(SID, expect.objectContaining({ scope: 'branch' }));
  });

  it('offers a way back to the thread, even with nothing to list', async () => {
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [] });
    openFromThread({ path: 'src/a.ts' });
    const view = render(ChangesReviewPanel, { sessionId: SID });

    await fireEvent.click(await view.findByRole('button', { name: /Back to the thread/ }));
    expect(messageStore.getActiveTab(SID)).toBe('activity');

    // Back on Changes by its tab: nothing to go back to.
    messageStore.setActiveTab(SID, 'changes');
    await tick();
    expect(back(view.container)).toBeNull();
  });

  it('forgets the way back once you leave the tab yourself', async () => {
    const entries = [entry('src/a.ts')];
    gitStatusStore.statusBySession = { [SID]: { entries } };
    mockGroveBench.getGitStatus.mockResolvedValue({ entries });
    openFromThread({ path: 'src/a.ts' });
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await view.findByRole('button', { name: /Back to the thread/ });

    messageStore.setActiveTab(SID, 'checkpoints');
    await tick();
    expect(SID in changesFocusStore.from).toBe(false);
  });

  it('offers no way back when opened from its tab', async () => {
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts')] } };
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(view.container)).toContain('content of src/a.ts'));
    expect(back(view.container)).toBeNull();
  });

  describe('with a linked project', () => {
    const LINKED = '/code/billing';
    beforeEach(() => {
      store.repos = ['/code/app', LINKED];
      store.sessions = [{ id: SID, branch: 'fix-login', repoPath: '/code/app', status: 'running', linkedRepos: [LINKED] }];
      mockGroveBench.getDefaultBranch.mockResolvedValue('main');
      gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/a.ts'), entry('src/own.ts')] } };
      mockGroveBench.getGitStatus.mockImplementation(async (_id: string, opts?: { scope?: string; linkedRepo?: string }) => (
        opts?.linkedRepo
          ? inTabs(['lib/pay.ts', 'lib/refund.ts'], [])(_id, opts)
          : { entries: [entry('src/a.ts'), entry('src/own.ts')] }
      ));
    });
    afterEach(() => {
      store.repos = [];
    });

    it("comes back to the thread's own project for its file, from a linked one", async () => {
      const view = render(ChangesReviewPanel, { sessionId: SID });
      await fireEvent.click(within(await view.findByTestId('changes-project-switch')).getByText('billing'));
      await waitFor(() => expect(view.container.querySelector('[data-file-key="lib/pay.ts:false"]')).not.toBeNull());

      openFromThread({ path: 'src/own.ts' });
      await waitFor(() => expect(selected(view.container, 'src/own.ts:false')).toBe(true));
      expect(back(view.container)).not.toBeNull();
    });

    it("opens the linked project at a file in its worktree", async () => {
      openFromThread({ linkedRepo: LINKED, path: 'lib/refund.ts' });
      const view = render(ChangesReviewPanel, { sessionId: SID });
      await waitFor(() => expect(selected(view.container, 'lib/refund.ts:false')).toBe(true));
      expect(view.getByTestId('linked-changes-note')).toBeInTheDocument();
      expect(SID in changesFocusStore.requested).toBe(false);
      expect(back(view.container)).not.toBeNull();
    });

    it("says so for a project that isn't linked any more", async () => {
      openFromThread({ linkedRepo: '/code/gone', path: 'x.ts' });
      render(ChangesReviewPanel, { sessionId: SID });
      await waitFor(() => expect(changesFocusStore.notFound[SID]).toBe('x.ts'));
    });
  });
});

describe('ChangesReviewPanel from the keyboard', () => {
  const TWO_HUNKS = '--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n one\n-old\n+new\n@@ -40,1 +40,2 @@\n far\n+added\n';
  const FILES = ['src/a.ts', 'src/b.ts', 'src/c.ts'];

  /** The panel with these files, and git behind it: staging one moves it. */
  async function open(files = FILES.map((f) => entry(f))) {
    let listed = files;
    mockGroveBench.getFileDiff.mockResolvedValue({ kind: 'text', patch: TWO_HUNKS });
    mockGroveBench.getGitStatus.mockImplementation(() => Promise.resolve({ entries: listed.map((e) => ({ ...e })) }));
    const setStaged = (staged: boolean) => ((_id: string, path: string) => {
      listed = listed.map((e) => (e.filePath === path ? { ...e, staged } : e));
      return Promise.resolve();
    }) as never;
    mockGroveBench.stageFile.mockImplementation(setStaged(true));
    mockGroveBench.unstageFile.mockImplementation(setStaged(false));
    mockGroveBench.revertFile.mockImplementation(((_id: string, path: string) => {
      listed = listed.filter((e) => e.filePath !== path);
      return Promise.resolve();
    }) as never);
    gitStatusStore.statusBySession = { [SID]: { entries: listed } };
    const view = render(ChangesReviewPanel, { sessionId: SID });
    await waitFor(() => expect(diffText(view.container)).toContain('added'));
    const row = (key: string) => view.container.querySelector<HTMLElement>(`[data-file-key="${key}"]`);
    const plus = (side: string, line: number) => view.container.querySelector<HTMLElement>(`.diff-add-comment[data-side="${side}"][data-line="${line}"]`)!;
    return { ...view, row, plus };
  }
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

  it('puts the keyboard in the comment box, and back on the line after', async () => {
    const { plus, getByPlaceholderText, getByRole, queryByPlaceholderText, container } = await open();
    const box = () => getByPlaceholderText('What should the agent change here?');
    plus('new', 2).focus();
    await fireEvent.click(plus('new', 2));
    await waitFor(() => expect(box()).toHaveFocus());
    // Typed in the box, so not shortcuts.
    await press('s');
    await press('x');
    expect(mockGroveBench.stageFile).not.toHaveBeenCalled();
    expect(container.querySelector('[data-viewed]')).toBeNull();

    await press('Escape');
    await waitFor(() => expect(plus('new', 2)).toHaveFocus());
    expect(queryByPlaceholderText('What should the agent change here?')).toBeNull();

    await fireEvent.click(plus('new', 2));
    await waitFor(() => expect(box()).toHaveFocus());
    await fireEvent.input(box(), { target: { value: 'Why?' } });
    await fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(plus('new', 2)).toHaveFocus());

    getByRole('button', { name: 'edit' }).focus();
    await fireEvent.click(getByRole('button', { name: 'edit' }));
    await waitFor(() => expect(container.querySelector('[data-review-comment] textarea')).toHaveFocus());
    await press('Escape');
    await waitFor(() => expect(plus('new', 2)).toHaveFocus());

    getByRole('button', { name: 'delete' }).focus();
    await fireEvent.click(getByRole('button', { name: 'delete' }));
    await waitFor(() => expect(plus('new', 2)).toHaveFocus());
    expect(reviewStore.getComments(SID)).toEqual([]);
  });

  it('takes its letter keys only from inside the panel, whatever Caps Lock does', async () => {
    const { row } = await open();
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      outside.focus();
      await press('s');
      document.body.focus();
      await fireEvent.keyDown(document.body, { key: 's' });
      expect(mockGroveBench.stageFile).not.toHaveBeenCalled();
    } finally {
      outside.remove();
    }
    row('src/a.ts:false')!.focus();
    await press('S');
    expect(mockGroveBench.stageFile).toHaveBeenCalledWith(SID, 'src/a.ts');
  });

  it("stages nothing from the panel's own dialog, which is drawn outside it", async () => {
    const { getByRole, findByRole } = await open();
    await fireEvent.click(getByRole('button', { name: 'Revert' }));
    const cancel = within(await findByRole('dialog')).getByRole('button', { name: 'Cancel' });
    cancel.focus();
    await press('s');
    expect(mockGroveBench.stageFile).not.toHaveBeenCalled();
  });

  it('leaves the arrow keys to the commit message', async () => {
    const { getByPlaceholderText, row } = await open([entry('src/a.ts', { staged: true }), entry('src/b.ts')]);
    const message = getByPlaceholderText('Commit message…');
    message.focus();
    for (const key of ['ArrowDown', 'ArrowUp']) {
      await press(key);
      expect(message).toHaveFocus();
    }
    expect(row('src/a.ts:true')).toHaveAttribute('aria-current', 'true');
  });

  it('follows a file as it is staged and unstaged, with the keyboard on it', async () => {
    const { row } = await open();
    row('src/b.ts:false')!.focus();
    await fireEvent.click(row('src/b.ts:false')!);
    await press('s');
    await waitFor(() => expect(row('src/b.ts:true')).toHaveFocus());
    expect(row('src/b.ts:true')).toHaveAttribute('aria-current', 'true');
    expect(row('src/b.ts:true')).toHaveAttribute('data-region-focus');

    // Again undoes it, rather than acting on another file.
    await press('s');
    await waitFor(() => expect(row('src/b.ts:false')).toHaveFocus());
    expect(mockGroveBench.unstageFile).toHaveBeenCalledWith(SID, 'src/b.ts');
  });

  it('goes to the next file when one is reverted, or the one before the last', async () => {
    const { row, getByRole, findByRole } = await open();
    const revert = async (key: string) => {
      await fireEvent.click(row(key)!);
      const button = getByRole('button', { name: 'Revert' });
      button.focus();
      await fireEvent.click(button);
      await fireEvent.click(within(await findByRole('dialog')).getByRole('button', { name: 'Revert' }));
    };
    await revert('src/b.ts:false');
    await waitFor(() => expect(row('src/c.ts:false')).toHaveFocus());
    await revert('src/c.ts:false');
    await waitFor(() => expect(row('src/a.ts:false')).toHaveFocus());
  });

  it("doesn't take the keyboard from elsewhere when the files change", async () => {
    const { row } = await open();
    expect(document.body).toHaveFocus();
    gitStatusStore.statusBySession = { [SID]: { entries: [entry('src/c.ts')] } };
    await waitFor(() => expect(row('src/c.ts:false')).toHaveAttribute('aria-current', 'true'));
    await tick();
    expect(document.body).toHaveFocus();
  });

  it('moves the keyboard with n and p from the diff, and only the Tab stop from elsewhere', async () => {
    const { plus, row, container } = await open();
    plus('new', 1).focus();
    await press('n');
    expect(plus('new', 40)).toHaveFocus();
    await press('p');
    expect(plus('new', 1)).toHaveFocus();

    row('src/a.ts:false')!.focus();
    await press('n');
    expect(row('src/a.ts:false')).toHaveFocus();
    expect(container.querySelectorAll('.diff-add-comment[tabindex="0"]')).toHaveLength(1);
    expect(plus('new', 40)).toHaveAttribute('tabindex', '0');
  });

  it('goes to the first line shown when hidden lines are opened', async () => {
    mockGroveBench.getFileLines.mockResolvedValueOnce({ lines: Array.from({ length: 60 }, (_, i) => `line ${i + 1}`) });
    const { container, plus } = await open();
    const all = [...container.querySelectorAll<HTMLElement>('[data-expander] button')].find((b) => b.textContent?.trim() === 'all')!;
    all.focus();
    await fireEvent.click(all);
    await waitFor(() => expect(plus('new', 3)).toHaveFocus());
  });

  it('drives the filter as a combobox', async () => {
    const { getByRole, getAllByRole, row, queryByRole } = await open();
    const filter = getByRole('combobox', { name: 'Filter files' }) as HTMLInputElement;
    filter.focus();
    expect(filter).toHaveAttribute('aria-expanded', 'false');
    await fireEvent.input(filter, { target: { value: 'src' } });
    expect(filter).toHaveAttribute('aria-expanded', 'true');
    await press('ArrowDown');
    await tick();
    const options = getAllByRole('option');
    expect(options.map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(filter).toHaveAttribute('aria-activedescendant', options[1].id);
    await press('Enter');
    await waitFor(() => expect(row('src/b.ts:false')).toHaveFocus());
    expect(row('src/b.ts:false')).toHaveAttribute('aria-current', 'true');

    filter.focus();
    await fireEvent.input(filter, { target: { value: 'c.ts' } });
    await press('Escape');
    expect(filter).toHaveFocus();
    expect(filter.value).toBe('');
    expect(queryByRole('listbox')).toBeNull();
  });

  it('says which sections are folded', async () => {
    const { getByRole } = await open();
    const header = getByRole('button', { name: 'Changes 3' });
    expect(header).toHaveAttribute('aria-expanded', 'true');
    await fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the keyboard on the scope while it switches', async () => {
    const { getByRole } = await open();
    let answer!: (v: { entries: GitStatusEntry[] }) => void;
    mockGroveBench.getDefaultBranch.mockResolvedValue('main');
    mockGroveBench.getGitStatus.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const all = getByRole('radio', { name: 'Committed' });
    all.focus();
    await fireEvent.click(all);
    expect(all).toBeEnabled();
    answer({ entries: [entry('src/z.ts')] });
    await waitFor(() => expect(all).toBeChecked());
    expect(all).toHaveFocus();
  });
});
