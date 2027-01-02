import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, waitFor, within } from '@testing-library/svelte';
import { createRawSnippet, tick } from 'svelte';

import '../__mocks__/setup.js';
import ReviewDiffPanel from './ReviewDiffPanel.svelte';
import { reviewStore } from '../stores/review.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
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
    loadFileLines: () => Promise.reject(new Error('not asked for')),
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

  it('counts in the comparison it was ticked in, not in another with the same file', async () => {
    const { row, box, shows, container, rerender } = open([entry('a.ts'), entry('b.ts')]);
    await shows('new a.ts');
    await fireEvent.click(box());
    expect(row('a.ts:false')).toHaveAttribute('data-viewed', 'true');

    await rerender({ sourceKey: 'branch:main' });
    expect(row('a.ts:false')).not.toHaveAttribute('data-viewed');
    expect(row('a.ts:false')).not.toHaveAttribute('data-changed-since-viewed');
    expect(container).not.toHaveTextContent('viewed');

    await rerender({ sourceKey: 'working' });
    expect(row('a.ts:false')).toHaveAttribute('data-viewed', 'true');
    await rerender({ entries: [entry('a.ts', { contentHash: 'edited' }), entry('b.ts')] });
    expect(row('a.ts:false')).toHaveAttribute('data-changed-since-viewed', 'true');
  });

  it("is ticked for a file's staged and unstaged parts apart", async () => {
    const { row, box, shows, container } = open([entry('a.ts', { staged: true }), entry('a.ts')]);
    await shows('new a.ts');
    await fireEvent.click(box());
    expect(row('a.ts:true')).toHaveAttribute('data-viewed', 'true');
    expect(row('a.ts:false')).not.toHaveAttribute('data-viewed');
    expect(container).toHaveTextContent('1 of 2 viewed');
  });

  it('starts again for marks saved before they said which comparison they were for', async () => {
    localStorage.setItem(`grove-bench:review:${SID}`, JSON.stringify({ viewed: { 'a.ts': 'a.ts-1' }, comments: [] }));
    const { row, box, shows } = open([entry('a.ts')]);
    await shows('new a.ts');
    expect(box()).not.toBeChecked();
    await fireEvent.click(box());
    expect(row('a.ts:false')).toHaveAttribute('data-viewed', 'true');
  });
});

describe('A repository inside the project', () => {
  it("is listed by its folder's name, and can't be staged", async () => {
    const onStage = vi.fn();
    const { container, row, shows, queryByRole } = open([entry('vendor/x/', { status: 'untracked' }), entry('new.ts', { status: 'untracked' })],
      { 'vendor/x/:false': { kind: 'text', patch: '' } }, { onStage, onUnstage: vi.fn() });
    expect(row('vendor/x/:false')).toHaveTextContent(/^\?\s*Untracked\s*x\s*vendor\/$/);
    await shows('vendor/x is a git repository of its own');
    expect(container).not.toHaveTextContent('No diff available');
    expect(queryByRole('button', { name: 'Stage' })).toBeNull();
    row('vendor/x/:false').focus();
    await fireEvent.keyDown(row('vendor/x/:false'), { key: 's' });
    expect(onStage).not.toHaveBeenCalled();

    await fireEvent.click(row('new.ts:false'));
    expect(queryByRole('button', { name: 'Stage' })).toBeInTheDocument();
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

describe('A comment and the code it was written on', () => {
  const PLACEHOLDER = 'What should the agent change here?';
  const before = patchOf('@@ -1,2 +1,4 @@', ' start();', '+removeUsers();', '+done();', ' end();');
  /** The same with a line put in above, so every number below is one more. */
  const pushedDown = patchOf('@@ -1,2 +1,5 @@', ' start();', '+deleteTempFiles();', '+removeUsers();', '+done();', ' end();');
  /** The line is gone, and other code has its number. */
  const rewritten = patchOf('@@ -1,2 +1,4 @@', ' start();', '+deleteTempFiles();', '+done();', ' end();');
  const edited = (path: string, over: Partial<GitStatusEntry> = {}) => entry(path, { contentHash: `${path}-2`, ...over });

  async function openAt(files = [entry('a.ts'), entry('b.ts')], over: Record<string, unknown> = {}) {
    const diffs: Record<string, FileDiffResult> = { 'a.ts:false': before };
    const view = open(files, diffs, over);
    await view.shows('removeUsers');
    const box = () => view.container.querySelector<HTMLTextAreaElement>(`textarea[placeholder="${PLACEHOLDER}"]`);
    const type = async (text: string, line = 2) => {
      await fireEvent.click(view.plus('new', line));
      await waitFor(() => expect(box()).toHaveFocus());
      await fireEvent.input(box()!, { target: { value: text } });
    };
    const add = () => fireEvent.click(view.getByRole('button', { name: 'Add comment' }));
    return { ...view, diffs, textBox: box, type, add };
  }
  /** The line a card or a comment box is drawn under. */
  const under = (el: Element | null) => el?.previousElementSibling?.textContent?.replace(/\s+/g, ' ').trim();
  const card = (container: HTMLElement) => container.querySelector('[data-review-comment]');

  describe('while you type', () => {
    it('follows its line when code goes in above it', async () => {
      const { diffs, rerender, type, add, shows, textBox, container } = await openAt();
      await type('Only the inactive ones');
      diffs['a.ts:false'] = pushedDown;
      await rerender({ entries: [edited('a.ts'), entry('b.ts')] });
      await shows('deleteTempFiles');
      await waitFor(() => expect(under(textBox()!.closest('[data-review-composer]'))).toContain('removeUsers'));
      expect(textBox()).toHaveValue('Only the inactive ones');
      expect(textBox()).toHaveFocus();
      expect(container).toHaveTextContent('Comment on line 3');
      await add();
      expect(reviewStore.getComments(SID)[0]).toMatchObject({ startLine: 3, endLine: 3, snippet: 'removeUsers();', body: 'Only the inactive ones' });
    });

    it('stays, and says the code changed, when its line has gone', async () => {
      const { diffs, rerender, type, add, shows, textBox, container } = await openAt();
      await type('Only the inactive ones');
      diffs['a.ts:false'] = rewritten;
      await rerender({ entries: [edited('a.ts'), entry('b.ts')] });
      await shows('deleteTempFiles');
      await waitFor(() => expect(container).toHaveTextContent('The code changed since you opened this.'));
      expect(textBox()).toHaveValue('Only the inactive ones');
      expect(textBox()).toHaveFocus();
      expect(textBox()!.closest('[data-review-composer]')).toHaveTextContent('removeUsers();');
      await add();
      expect(reviewStore.getComments(SID)[0]).toMatchObject({ snippet: 'removeUsers();', body: 'Only the inactive ones' });
    });

    it('is there again after another file, with a way back to it', async () => {
      const { row, type, shows, textBox, getByRole, queryByRole } = await openAt();
      await type('Half a thou');
      expect(queryByRole('button', { name: /unfinished/ })).toBeNull();
      await fireEvent.click(row('b.ts:false'));
      await shows('new b.ts');
      expect(textBox()).toBeNull();
      await fireEvent.click(getByRole('button', { name: '1 unfinished comment' }));
      expect(row('a.ts:false')).toHaveAttribute('aria-current', 'true');
      await waitFor(() => expect(textBox()).toHaveFocus());
      expect(textBox()).toHaveValue('Half a thou');
    });

    it('goes when nothing was typed in it', async () => {
      const { row, plus, shows, textBox, queryByRole } = await openAt();
      await fireEvent.click(plus('new', 2));
      await waitFor(() => expect(textBox()).toHaveFocus());
      await fireEvent.click(row('b.ts:false'));
      await shows('new b.ts');
      expect(queryByRole('button', { name: /unfinished/ })).toBeNull();
      await fireEvent.click(row('a.ts:false'));
      await shows('removeUsers');
      expect(textBox()).toBeNull();
    });

    it('stays in reach, with the keyboard, when its file leaves the list', async () => {
      const { rerender, type, add, shows, textBox } = await openAt();
      await type('Only the inactive ones');
      await rerender({ entries: [entry('b.ts')] });
      await shows('new b.ts');
      await waitFor(() => expect(textBox()).toHaveFocus());
      expect(textBox()).toHaveValue('Only the inactive ones');
      expect(textBox()!.closest('[data-review-composer]')).toHaveTextContent('a.ts');
      await add();
      expect(reviewStore.getComments(SID)[0]).toMatchObject({ filePath: 'a.ts', snippet: 'removeUsers();', body: 'Only the inactive ones' });
    });

    it('keeps the keyboard when its file is staged meanwhile', async () => {
      const { diffs, rerender, type, row, textBox, container } = await openAt();
      await type('Only the inactive ones');
      textBox()!.setSelectionRange(5, 5);
      diffs['a.ts:true'] = before;
      await rerender({ entries: [entry('a.ts', { staged: true }), entry('b.ts')] });
      expect(row('a.ts:true')).toHaveAttribute('aria-current', 'true');
      // Never on the row: letters typed there are shortcuts.
      expect(row('a.ts:true')).not.toHaveFocus();
      await waitFor(() => expect(textBox()).toHaveFocus());
      expect(textBox()).toHaveValue('Only the inactive ones');

      // Drawn again on another line, with the cursor where it was.
      textBox()!.setSelectionRange(5, 5);
      diffs['a.ts:true'] = pushedDown;
      await rerender({ entries: [edited('a.ts', { staged: true }), entry('b.ts')] });
      await waitFor(() => expect(container).toHaveTextContent('Comment on line 3'));
      await waitFor(() => expect(textBox()).toHaveFocus());
      expect(textBox()!.selectionStart).toBe(5);
    });

    it('stays in reach with no files left at all, and from another comparison', async () => {
      const { rerender, type, textBox, getByRole, shows } = await openAt();
      await type('Only the inactive ones');
      textBox()!.blur();
      await rerender({ entries: [], sourceKey: 'branch:main', commentContext: 'branch vs main' });
      await shows('Nothing changed');
      await fireEvent.click(getByRole('button', { name: '1 unfinished comment' }));
      await waitFor(() => expect(textBox()).toHaveFocus());
      expect(textBox()).toHaveValue('Only the inactive ones');
    });

    it('is there again after the thread was closed', async () => {
      const first = await openAt();
      await first.type('Only the inactive ones');
      first.unmount();
      const { textBox } = await openAt();
      expect(textBox()).toHaveValue('Only the inactive ones');
    });

    it('keeps the text in it when a comment is started on another line', async () => {
      const { container, plus, type, getAllByRole } = await openAt();
      await type('First');
      await fireEvent.click(plus('new', 3));
      await waitFor(() => expect(container.querySelectorAll('[data-review-composer]')).toHaveLength(2));
      await waitFor(() => expect(container.querySelectorAll('textarea')[1]).toHaveFocus());
      expect(container.querySelectorAll('textarea')[0]).toHaveValue('First');
      await fireEvent.input(container.querySelectorAll('textarea')[1], { target: { value: 'Second' } });
      await fireEvent.click(getAllByRole('button', { name: 'Add comment' })[1]);
      expect(reviewStore.getComments(SID).map((c) => [c.startLine, c.body])).toEqual([[3, 'Second']]);
      expect(container.querySelector('textarea')).toHaveValue('First');
    });

    it('keeps what was changed in a comment after another file', async () => {
      const { row, type, add, shows, getByRole, container } = await openAt();
      await type('Why?');
      await add();
      await fireEvent.click(getByRole('button', { name: 'edit' }));
      await waitFor(() => expect(getByRole('textbox', { name: 'Edit comment' })).toHaveFocus());
      await fireEvent.input(getByRole('textbox', { name: 'Edit comment' }), { target: { value: 'Why not keep them?' } });
      await fireEvent.click(row('b.ts:false'));
      await shows('new b.ts');
      await fireEvent.click(row('a.ts:false'));
      await shows('removeUsers');
      expect(getByRole('textbox', { name: 'Edit comment' })).toHaveValue('Why not keep them?');
      await fireEvent.click(getByRole('button', { name: 'Save' }));
      expect(reviewStore.getComments(SID).map((c) => c.body)).toEqual(['Why not keep them?']);
      expect(card(container)).toHaveTextContent('Why not keep them?');
    });

    it('says how many lines of its range were hidden', async () => {
      const diffs = { 'a.ts:false': patchOf('@@ -1,1 +1,2 @@', ' one', '+two', '@@ -40,1 +41,2 @@', ' far', '+added') };
      const { shows, plus, getByPlaceholderText, getByRole } = open([entry('a.ts')], diffs);
      await shows('added');
      await fireEvent.click(plus('new', 1));
      await fireEvent.click(plus('new', 42), { shiftKey: true });
      await fireEvent.input(getByPlaceholderText(PLACEHOLDER), { target: { value: 'All of this' } });
      await fireEvent.click(getByRole('button', { name: 'Add comment' }));
      expect(reviewStore.getComments(SID)[0]).toMatchObject({ startLine: 1, endLine: 42, snippet: 'one\ntwo\n[38 lines not shown]\nfar\nadded' });
    });
  });

  describe('once added', () => {
    async function commented(over: Record<string, unknown> = {}) {
      const view = await openAt(undefined, over);
      await view.type('Only the inactive ones');
      await view.add();
      expect(under(card(view.container))).toContain('removeUsers');
      return view;
    }
    function sent(getByRole: (role: string, options: { name: string }) => HTMLElement) {
      const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
      try {
        getByRole('button', { name: 'Send to agent' }).click();
        return submit.mock.calls[0][1].outgoing;
      } finally {
        submit.mockRestore();
      }
    }

    it('follows its line when code goes in above it', async () => {
      const { diffs, rerender, shows, container, getByRole } = await commented();
      diffs['a.ts:false'] = pushedDown;
      await rerender({ entries: [edited('a.ts'), entry('b.ts')] });
      await shows('deleteTempFiles');
      expect(under(card(container))).toContain('removeUsers');
      expect(card(container)).toHaveTextContent('Line 3');
      expect(sent(getByRole)).toContain('### a.ts:3\n```ts\nremoveUsers();');
    });

    it('is marked outdated, not drawn under the code now there, when its line has gone', async () => {
      const { diffs, rerender, shows, container, getByRole } = await commented();
      diffs['a.ts:false'] = rewritten;
      await rerender({ entries: [edited('a.ts'), entry('b.ts')] });
      await shows('deleteTempFiles');
      expect(card(container)).toHaveTextContent('outdated');
      expect(card(container)).toHaveTextContent('removeUsers();');
      expect(card(container)!.compareDocumentPosition(container.querySelector('[data-hunk]')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(sent(getByRole)).toContain('### a.ts:2 (outdated: the code changed since this comment)\n```ts\nremoveUsers();');
    });

    it('says so when sent from another list of changes, though its file is in that too', async () => {
      const { rerender, shows, getByRole } = await commented({ commentContext: 'branch vs main' });
      await rerender({ commentContext: undefined, sourceKey: 'other' });
      await shows('removeUsers');
      expect(sent(getByRole)).toContain('### a.ts:2 (branch vs main) (line numbers from when this was written: on other changes than the ones listed now)');
    });

    describe('when its diff no longer shows the line', () => {
      /** An edit further down, once the line was committed. */
      const elsewhere = patchOf('@@ -40,1 +40,2 @@', ' far();', '+other();');
      const committed = ['start();', 'removeUsers();', 'done();', 'end();'];
      const was = '### a.ts:2 (line numbers from when this was written: the diff doesn\'t show them now)';
      const gone = '### a.ts:2 (outdated: the code changed since this comment)';

      it.each([
        ['is not outdated while the file still has it', committed, was],
        ['is outdated once the file has it no more', ['start();', 'end();'], gone],
      ])('%s', async (_name, lines, heading) => {
        const loadFileLines = vi.fn(() => Promise.resolve({ lines }));
        const { diffs, rerender, shows, container, getByRole } = await commented({ loadFileLines });
        expect(loadFileLines).not.toHaveBeenCalled();
        diffs['a.ts:false'] = elsewhere;
        await rerender({ entries: [edited('a.ts'), entry('b.ts')] });
        await shows('other();');
        await waitFor(() => expect(card(container)!.textContent!.includes('outdated')).toBe(heading === gone), { timeout: 5000 });
        await waitFor(() => expect(loadFileLines).toHaveBeenCalledTimes(1), { timeout: 5000 });
        await loadFileLines.mock.results[0].value;
        await tick();
        expect(sent(getByRole)).toContain(heading);
      });

      it.each([[committed, was], [['start();', 'end();'], gone]])('is checked in the file when sent from another one: %j', async (lines, heading) => {
        const files = (a: GitStatusEntry) => [a, ...['b.ts', 'c.ts', 'd.ts'].map((f) => entry(f))];
        const view = await openAt(files(entry('a.ts')), { loadFileLines: () => Promise.resolve({ lines }) });
        await view.type('Only the inactive ones');
        await view.add();
        await fireEvent.click(view.row('d.ts:false'));
        await view.shows('new d.ts');
        view.diffs['a.ts:false'] = elsewhere;
        await view.rerender({ entries: files(edited('a.ts')) });
        const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
        try {
          await fireEvent.click(view.getByRole('button', { name: 'Send to agent' }));
          await waitFor(() => expect(submit.mock.calls.map(([, m]) => m.outgoing)).toEqual([expect.stringContaining(heading)]), { timeout: 5000 });
          expect(reviewStore.getComments(SID)).toEqual([]);
        } finally {
          submit.mockRestore();
        }
      });
    });

    it('can still be sent or discarded when no files are left', async () => {
      const { rerender, shows, container, getByRole } = await commented();
      await rerender({ entries: [] });
      await shows('Nothing changed');
      const bar = container.querySelector<HTMLElement>('[data-review-bar]')!;
      expect(bar).toHaveTextContent('1 review comment');
      expect(within(bar).getByRole('button', { name: 'Discard' })).toBeInTheDocument();
      expect(sent(getByRole)).toContain('Only the inactive ones');
      expect(reviewStore.getComments(SID)).toEqual([]);
    });

    describe('in a file edited while you looked at another', () => {
      const files = (a: GitStatusEntry) => [a, ...['b.ts', 'c.ts', 'd.ts'].map((f) => entry(f))];
      async function awayFrom(now: FileDiffResult | Error) {
        const view = await openAt(files(entry('a.ts')));
        await view.type('Only the inactive ones');
        await view.add();
        await fireEvent.click(view.row('d.ts:false'));
        await view.shows('new d.ts');
        await view.rerender({ entries: files(edited('a.ts')) });
        view.loadDiff.mockImplementation((e) => (now instanceof Error ? Promise.reject(now) : Promise.resolve(e.filePath === 'a.ts' ? now : before)));
        return view;
      }
      const lineOf = (text: string) => /^### (.*)$/m.exec(text)?.[1];

      it.each(['Send to agent', 'To prompt'])('goes with its lines as they are now: %s', async (name) => {
        const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
        const append = vi.spyOn(messageStore, 'appendToPrompt').mockImplementation(() => {});
        const took = () => submit.mock.calls.map(([, m]) => m.outgoing).concat(append.mock.calls.map(([, text]) => text)).map(lineOf);
        try {
          const { getByRole } = await awayFrom(pushedDown);
          await fireEvent.click(getByRole('button', { name }));
          await waitFor(() => expect(took()).toEqual(['a.ts:3']));
          expect(reviewStore.getComments(SID)).toEqual([]);
        } finally {
          submit.mockRestore();
          append.mockRestore();
        }
      });

      it.each([
        ['its line has gone', rewritten, 'a.ts:2 (outdated: the code changed since this comment)'],
        ["git can't say", new Error('index locked'), "a.ts:2 (line numbers from when this was written: the file's changes can't be read now)"],
        ['it has no lines any more', { kind: 'binary' } as const, "a.ts:2 (line numbers from when this was written: the file's changes can't be read now)"],
      ])('says so when %s', async (_why, now, line) => {
        const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
        try {
          const { getByRole } = await awayFrom(now);
          await fireEvent.click(getByRole('button', { name: 'Send to agent' }));
          await waitFor(() => expect(submit.mock.calls.map(([, m]) => lineOf(m.outgoing))).toEqual([line]));
        } finally {
          submit.mockRestore();
        }
      });

      it('goes once, without a comment added while its diff is read', async () => {
        const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
        try {
          const { getByRole, loadDiff } = await awayFrom(pushedDown);
          let read = (_: FileDiffResult) => {};
          loadDiff.mockImplementation(() => new Promise((resolve) => { read = resolve; }));
          await fireEvent.click(getByRole('button', { name: 'Send to agent' }));
          await fireEvent.click(getByRole('button', { name: 'To prompt' }));
          const { id: _id, createdAt: _made, ...comment } = reviewStore.getComments(SID)[0];
          reviewStore.addComment(SID, { ...comment, filePath: 'd.ts', body: 'Another' });
          read(pushedDown);
          await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
          expect(submit.mock.calls[0][1].outgoing).not.toContain('Another');
          expect(reviewStore.getComments(SID).map((c) => c.body)).toEqual(['Another']);
        } finally {
          submit.mockRestore();
        }
      });
    });

    it("is not on the file's staged part, until that is all there is", async () => {
      const { diffs, rerender, row, shows, container } = await commented();
      diffs['a.ts:true'] = before;
      await rerender({ entries: [entry('a.ts', { staged: true }), entry('a.ts')] });
      expect(row('a.ts:true').querySelector('[title="1 review comment"]')).toBeNull();
      expect(row('a.ts:false').querySelector('[title="1 review comment"]')).not.toBeNull();
      await fireEvent.click(row('a.ts:true'));
      expect(row('a.ts:true')).toHaveAttribute('aria-current', 'true');
      await shows('removeUsers');
      expect(card(container)).toBeNull();

      await rerender({ entries: [entry('a.ts', { staged: true })] });
      await waitFor(() => expect(under(card(container))).toContain('removeUsers'));
    });

    it('still shows when saved before it said whether it was staged', () => {
      localStorage.setItem(`grove-bench:review:${SID}`, JSON.stringify({ viewed: {}, comments: [
        { id: 'rc-1', filePath: 'a.ts', side: 'new', startLine: 2, endLine: 2, snippet: 'removeUsers();', body: 'From before', createdAt: 0 },
      ] }));
      const { container } = open([entry('a.ts', { staged: true })], { 'a.ts:true': before });
      return waitFor(() => expect(under(card(container))).toContain('removeUsers'));
    });
  });
});

describe('A change that the lines as drawn hide', () => {
  it('is said over the diff', async () => {
    const { shows, container } = open([entry('a.ts')], { 'a.ts:false': patchOf('@@ -1 +1 @@', '-same();\r', '+same();') });
    await shows('Only the line endings changed, from CRLF to LF.');
    expect(container).toHaveTextContent('same();');
  });

  it('is said in place of the diff when git stores the file the same, as with other line endings', async () => {
    const { shows, container } = open([entry('a.ts')], { 'a.ts:false': { kind: 'text', patch: '' } }, { onStage: vi.fn(), onUnstage: vi.fn() });
    await shows('Git finds no changes to show here.');
    expect(container).not.toHaveTextContent('No diff available');
  });

  it("is said in place of the diff when only the file's mode changed", async () => {
    const { shows, container } = open([entry('run.sh')], { 'run.sh:false': { kind: 'text', patch: 'diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n' } });
    await shows("Only the file's mode changed, from 100644 to 100755");
    expect(container).not.toHaveTextContent('No diff available');
  });

  it('shows hidden and reordering characters as codes, and sends the comment with the real ones', async () => {
    const code = 'if (user === "admin\u200b") {\u202e';
    const { shows, plus, getByRole } = open([entry('a.ts')], { 'a.ts:false': patchOf('@@ -1 +1 @@', '-ok();', `+${code}`) });
    await shows('if (user === "admin<U+200B>") {<U+202E>');
    await shows("This has characters that don't show");
    await fireEvent.click(plus('new', 1));
    await fireEvent.input(getByRole('textbox', { name: 'Review comment' }), { target: { value: 'What is this?' } });
    await fireEvent.click(getByRole('button', { name: 'Add comment' }));
    expect(reviewStore.getComments(SID)[0].snippet).toBe(code);
  });
});

describe('The files listed as you filter', () => {
  it('open with the main button only', async () => {
    const { row, shows, getByRole } = open([entry('a.ts'), entry('b.ts')]);
    await shows('new a.ts');
    const filter = getByRole('combobox', { name: 'Filter files' });
    await fireEvent.focus(filter);
    await fireEvent.input(filter, { target: { value: 'b.ts' } });
    const listed = getByRole('option', { name: /b\.ts/ });
    // Cancelled, so the box keeps the keyboard and the list stays.
    expect(await fireEvent.mouseDown(listed, { button: 2 })).toBe(false);
    expect(row('b.ts:false')).not.toHaveAttribute('aria-current');
    await fireEvent.mouseDown(listed);
    expect(row('b.ts:false')).toHaveAttribute('aria-current', 'true');
  });
});

describe('A short window', () => {
  // jsdom has no layout: both are stubbed.
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
  const observer = globalThis.ResizeObserver;
  let resized: (() => void)[] = [];
  beforeEach(() => {
    resized = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { resized.push(() => cb([], this)); }
      observe() {} unobserve() {} disconnect() {}
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 50 });
  });
  afterEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
    vi.stubGlobal('ResizeObserver', observer);
  });

  it('keeps room for file rows on top of what is over and under them, and scrolls', async () => {
    const footer = createRawSnippet(() => ({ render: () => '<p>Commit</p>' }));
    const { shows, getByRole } = open([entry('a.ts'), entry('b.ts')], {}, { sidebarFooter: footer });
    await shows('new a.ts');
    resized.forEach((cb) => cb());
    const list = getByRole('group', { name: 'Changed files' });
    await waitFor(() => expect(list.style.getPropertyValue('--around-rows')).toBe('100px'), { timeout: 5000 });
    expect(list.className).toMatch(/max-h-\[max\(40%,calc\(var\(--around-rows\)\+[\d.]+rem\)\)\]/);
    expect(list.parentElement).toHaveClass('overflow-y-auto');
  });
});

describe('Find (Ctrl+F)', () => {
  const diff = patchOf('@@ -1,2 +1,2 @@', ' user();', '-const user = 1;', '+const person = user;');
  const ctrlF = (on: Element | Window = document.activeElement ?? window) => fireEvent.keyDown(on, { key: 'f', ctrlKey: true });
  afterEach(() => messageStore.setActiveTab(SID, 'activity'));

  async function find(over: Record<string, unknown> = {}) {
    const view = open([entry('a.ts'), entry('b.ts')], { 'a.ts:false': diff }, over);
    await view.shows('const person');
    const bar = () => view.queryByRole('textbox', { name: 'Find in this file' });
    const says = (text: string) => waitFor(() => expect(within(view.getByRole('search')).getByRole('status')).toHaveTextContent(text));
    return { ...view, bar, says };
  }

  it('finds in the file shown, goes through the matches, and leaves you on the line', async () => {
    const { row, bar, says, plus } = await find();
    row('a.ts:false').focus();
    await ctrlF();
    await waitFor(() => expect(bar()).toHaveFocus());
    await fireEvent.input(bar()!, { target: { value: 'USER' } });
    await says('1 of 3');
    await fireEvent.keyDown(bar()!, { key: 'Enter' });
    await says('2 of 3');
    await fireEvent.keyDown(bar()!, { key: 'Enter', shiftKey: true });
    await fireEvent.keyDown(bar()!, { key: 'Enter', shiftKey: true });
    await says('3 of 3');
    await fireEvent.keyDown(bar()!, { key: 'Escape' });
    expect(bar()).toBeNull();
    await waitFor(() => expect(plus('new', 2)).toHaveFocus());
  });

  it("counts a line both sides have once side by side, and looks in the next file you go to", async () => {
    const { row, bar, says, getByRole } = await find();
    await fireEvent.click(getByRole('button', { name: 'side-by-side' }));
    row('a.ts:false').focus();
    await ctrlF();
    await waitFor(() => expect(bar()).toHaveFocus());
    await fireEvent.input(bar()!, { target: { value: 'user' } });
    await says('1 of 3');
    await fireEvent.click(row('b.ts:false'));
    await says('No matches in the lines shown');
    await fireEvent.input(bar()!, { target: { value: 'new b' } });
    await says('1 of 1');
  });

  it('is for the thread while the keyboard is outside it, unless it covers the thread', async () => {
    const { bar } = await find();
    (document.activeElement as HTMLElement).blur();
    await ctrlF(window);
    expect(bar()).toBeNull();
    messageStore.setActiveTab(SID, 'changes');
    await ctrlF(window);
    await waitFor(() => expect(bar()).toHaveFocus());
  });

  it('is for the panel from the tabs beside the thread too', async () => {
    const { bar, container } = await find();
    const dock = document.createElement('div');
    dock.dataset.dock = 'work';
    const tab = dock.appendChild(document.createElement('button'));
    container.before(dock);
    dock.append(container);
    tab.focus();
    await ctrlF();
    await waitFor(() => expect(bar()).toHaveFocus());
    await fireEvent.keyDown(bar()!, { key: 'Escape' });
    expect(tab).toHaveFocus();
    dock.replaceWith(container);
  });

  it('puts the keyboard back where it was with no match, without scrolling the diff', async () => {
    const { row, bar, says } = await find();
    row('a.ts:false').focus();
    await ctrlF();
    await waitFor(() => expect(bar()).toHaveFocus());
    await fireEvent.input(bar()!, { target: { value: 'zebra' } });
    await says('No matches in the lines shown');
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    await fireEvent.keyDown(bar()!, { key: 'Escape' });
    expect(row('a.ts:false')).toHaveFocus();
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    focus.mockRestore();
  });

  it("doesn't open in a panel that isn't on screen", async () => {
    const { bar, rerender } = await find();
    messageStore.setActiveTab(SID, 'changes');
    await rerender({ active: false });
    await ctrlF(window);
    expect(bar()).toBeNull();
  });
});
