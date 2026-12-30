<script lang="ts" module>
  import { untrack } from 'svelte';
  import type { CommentAnchor, DiffLine, SideBySideRow, ContextGap, ReviewComment } from '../lib/diff-types.js';
  import { intralineRanges } from '../lib/diff-highlight.js';

  export function buildSideBySideRows(diffLines: DiffLine[]): SideBySideRow[] {
    const rows: SideBySideRow[] = [];
    let i = 0;
    while (i < diffLines.length) {
      const line = diffLines[i];
      if (line.type === 'hunk') {
        rows.push({ type: 'hunk', hunkText: line.text });
        i++;
        continue;
      }
      if (line.type === 'expander') {
        rows.push({ type: 'expander', gap: line.gap });
        i++;
        continue;
      }
      if (line.type === 'context') {
        rows.push({
          type: 'context',
          left: { lineNum: line.oldLineNum ?? line.lineNum, text: line.text },
          right: { lineNum: line.newLineNum ?? line.lineNum, text: line.text },
        });
        i++;
        continue;
      }
      const dels: DiffLine[] = [];
      const adds: DiffLine[] = [];
      while (i < diffLines.length && diffLines[i].type === 'del') { dels.push(diffLines[i]); i++; }
      while (i < diffLines.length && diffLines[i].type === 'add') { adds.push(diffLines[i]); i++; }
      // Every replacement starts with a hunk row, so a run never mixes an
      // old-then-new one (unpaired) with another: its first line says.
      const paired = dels.length === adds.length && !dels[0]?.unpaired;
      const maxLen = Math.max(dels.length, adds.length);
      for (let j = 0; j < maxLen; j++) {
        const ranges = paired ? intralineRanges(dels[j].text, adds[j].text) : null;
        rows.push({
          type: 'change',
          left: dels[j] ? { lineNum: dels[j].oldLineNum ?? dels[j].lineNum, text: dels[j].text } : undefined,
          right: adds[j] ? { lineNum: adds[j].newLineNum ?? adds[j].lineNum, text: adds[j].text } : undefined,
          leftRanges: ranges?.del,
          rightRanges: ranges?.add,
        });
      }
    }
    return rows;
  }

  /** Intraline change ranges for unified rendering: a run of N deletions
   *  followed by N additions is paired line-by-line (git's diff-highlight rule). */
  export function unifiedIntralineRanges(diffLines: DiffLine[]): Map<number, [number, number][]> {
    const out = new Map<number, [number, number][]>();
    let i = 0;
    while (i < diffLines.length) {
      if (diffLines[i].type !== 'del') { i++; continue; }
      const delStart = i;
      while (i < diffLines.length && diffLines[i].type === 'del') i++;
      const addStart = i;
      while (i < diffLines.length && diffLines[i].type === 'add') i++;
      const nDel = addStart - delStart;
      const nAdd = i - addStart;
      // A run is one replacement's (see buildSideBySideRows).
      if (nDel !== nAdd || diffLines[delStart].unpaired) continue;
      for (let j = 0; j < nDel; j++) {
        const r = intralineRanges(diffLines[delStart + j].text, diffLines[addStart + j].text);
        if (!r) continue;
        if (r.del.length) out.set(delStart + j, r.del);
        if (r.add.length) out.set(addStart + j, r.add);
      }
    }
    return out;
  }
</script>

<script lang="ts">
  import { languageForPath, highlightLine, highlightLineUncached, linesToColour, markRanges } from '../lib/diff-highlight.js';
  import { whenOnScreen } from '../lib/code-highlight.js';
  import { EXPAND_STEP } from '../lib/diff-context.js';
  import { keepFocus, moveFocus } from '../lib/return-focus.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { conflictMarkers, conflictSideLabel, type ConflictMarker } from '../lib/conflict-markers.js';
  import type { GitOperation } from '../../shared/types.js';

  let {
    lines,
    sideBySide = false,
    maxHeight = '400px',
    filePath = '',
    deferHighlight = false,
    onExpand,
    comments = [],
    composer = null,
    onAddComment,
    onSaveComment,
    onCancelComment,
    onUpdateComment,
    onRemoveComment,
    conflict = null,
  }: {
    lines: DiffLine[];
    sideBySide?: boolean;
    maxHeight?: string;
    filePath?: string;
    /** Colour the lines once the diff is on screen, in idle time, rather than
     *  while it renders: for diffs in the thread, where a page of them draws
     *  at once (see lib/code-highlight.ts). */
    deferHighlight?: boolean;
    /** Reveal hidden context for a gap; when absent, expander rows are not rendered. */
    onExpand?: (gap: ContextGap, dir: 'up' | 'down' | 'all') => void;
    /** Review comments for this file, rendered under their anchored line. */
    comments?: ReviewComment[];
    /** Open comment composer (rendered under `composer.endLine`). */
    composer?: CommentAnchor | null;
    /** Called from the line gutter "+" button; `shiftKey` asks to extend the open composer's range,
     *  `range` gives the lines picked with Shift and the arrow keys. */
    onAddComment?: (anchor: { side: 'old' | 'new'; lineNum: number; text: string; shiftKey: boolean; range?: CommentAnchor }) => void;
    onSaveComment?: (body: string) => void;
    onCancelComment?: () => void;
    onUpdateComment?: (id: string, body: string) => void;
    onRemoveComment?: (id: string) => void;
    /** Set for a file git stopped on: its conflict markers show in amber,
     *  each side named for what is under way. */
    conflict?: { operation?: GitOperation } | null;
  } = $props();

  let rows = $derived(sideBySide ? buildSideBySideRows(lines) : []);
  let intraline = $derived(sideBySide ? new Map<number, [number, number][]>() : unifiedIntralineRanges(lines));
  let lang = $derived(filePath ? languageForPath(filePath) : null);
  let markers = $derived(conflict ? conflictMarkers(lines) : null);
  const markerAt = (num: number | undefined): ConflictMarker | undefined =>
    markers && num !== undefined ? markers.get(num) : undefined;
  let root = $state<HTMLElement>();
  /** With deferHighlight: each line's coloured HTML by its text, worked out
   *  once the diff is on screen, in idle time. Kept here, not in
   *  diff-highlight's shared cache, so drawing a line never colours it there
   *  and then, however long the diff. */
  const colours = { lang: null as string | null, html: new Map<string, string>() };
  /** Bumped after each slice, so lines show their colours as they're done. */
  let colourVersion = $state(0);
  $effect(() => {
    if (!deferHighlight || !lang || !root) return;
    const language = lang;
    if (colours.lang !== language) {
      colours.lang = language;
      colours.html.clear();
    }
    const texts = linesToColour(lines);
    if (!texts) return;
    for (const text of colours.html.keys()) {
      if (!texts.has(text)) colours.html.delete(text);
    }
    const todo = [...texts].filter((text) => !colours.html.has(text));
    if (todo.length === 0) return;
    let next = 0;
    return whenOnScreen(root, (hasTime) => {
      // At least one line a slice, so a busy window still gets there.
      while (next < todo.length) {
        const text = todo[next++];
        colours.html.set(text, highlightLineUncached(text, language));
        if (!hasTime()) break;
      }
      colourVersion++;
      return next >= todo.length;
    });
  });
  /** With deferHighlight: the line's colours if they're worked out, else
   *  its escaped text. */
  function colourOf(text: string): string {
    void colourVersion; // read, so lines redraw as they're coloured
    return (colours.lang === lang && colours.html.get(text)) || highlightLine(text, null);
  }
  const hl = (text: string, ranges?: [number, number][]) => {
    const html = deferHighlight ? colourOf(text) : highlightLine(text, lang);
    return ranges && ranges.length ? markRanges(html, ranges) : html;
  };

  const canComment = $derived(!!onAddComment);

  function commentsAt(side: 'old' | 'new', lineNum: number | undefined): ReviewComment[] {
    if (lineNum === undefined || comments.length === 0) return [];
    return comments.filter(c => c.side === side && c.endLine === lineNum);
  }
  function composerAt(side: 'old' | 'new', lineNum: number | undefined): boolean {
    return !!composer && lineNum !== undefined && composer.side === side && composer.endLine === lineNum;
  }
  function inComposerRange(side: 'old' | 'new', lineNum: number | undefined): boolean {
    const range = picked ?? composer;
    return !!range && lineNum !== undefined && range.side === side && lineNum >= range.startLine && lineNum <= range.endLine;
  }

  // ── The keyboard in the diff ──
  // One Tab stop for the whole diff, as it can have 2,000 "+" buttons: the
  // arrow keys walk them and the hidden-lines buttons. Every one of them is
  // drawn with tabindex -1 and the stop is moved by hand, so moving it
  // doesn't make Svelte look at every line.
  const LINE = '.diff-add-comment';
  const STOPS = `${LINE}, [data-expander] button`;
  let stop: HTMLElement | null = null;
  /** The line the stop is on, to find it again once the diff is redrawn. */
  let stopLine: { side: string; line: string } | null = null;
  let stopFile = '';
  /** The keyboard was in the diff before it was redrawn, or in its open
   *  comment box, which is drawn again when its line moves. */
  let hadKeyboard = false;
  let hadBox: (() => Element | null | undefined) | null = null;
  /** Lines picked with Shift and the arrow keys, from the one it started on. */
  let picked = $state.raw<(CommentAnchor & { from: number }) | null>(null);
  /** The text of the lines picked, to tell when an edit put others there. */
  let pickedText = '';
  function textOf(range: CommentAnchor): string {
    return lines
      .filter((l) => {
        const at = l.type === 'hunk' || l.type === 'header' || l.type === 'expander' ? undefined
          : range.side === 'old' ? l.oldLineNum : l.newLineNum;
        return at !== undefined && at >= range.startLine && at <= range.endLine;
      })
      .map((l) => l.text)
      .join('\n');
  }

  function lineButton(side: string, line: number | string | undefined): HTMLElement | null {
    return root?.querySelector<HTMLElement>(`${LINE}[data-side="${side}"][data-line="${line}"]`) ?? null;
  }
  function asStop(el: EventTarget | null): HTMLElement | null {
    return el instanceof HTMLElement && el.matches(STOPS) && root?.contains(el) ? el : null;
  }
  function setStop(el: HTMLElement | null) {
    if (stop && stop !== el) stop.tabIndex = -1;
    stop = el;
    if (!el) return;
    el.tabIndex = 0;
    if (el.dataset.side && el.dataset.line) stopLine = { side: el.dataset.side, line: el.dataset.line };
  }
  $effect.pre(() => {
    void lines;
    void sideBySide;
    hadKeyboard = !!root?.contains(document.activeElement);
    hadBox = !hadKeyboard ? null : [openComposer, openEditBox].find((box) => box() === document.activeElement) ?? null;
  });
  $effect(() => {
    void lines;
    void sideBySide;
    void canComment;
    if (!root) return;
    if (filePath !== stopFile) {
      stopFile = filePath;
      stopLine = null;
      picked = null;
    }
    // The agent edited the file: these line numbers are other code now
    const range = untrack(() => picked);
    if (range && textOf(range) !== pickedText) picked = null;
    setStop((stopLine && (asStop(document.activeElement) ?? lineButton(stopLine.side, stopLine.line)))
      ?? root.querySelector<HTMLElement>(LINE) ?? root.querySelector<HTMLElement>(STOPS));
    if (hadKeyboard) void keepFocus(() => hadBox?.(), () => stop);
  });

  /** The diff's Tab stop, for a panel to put the keyboard in the diff. */
  export function tabStop(): HTMLElement | null {
    return stop;
  }
  /** Move the Tab stop to a hunk's first line, and with `focus` the keyboard. */
  export function goToHunk(hunk: Element, focus: boolean) {
    if (!root?.contains(hunk)) return;
    const first = [...root.querySelectorAll<HTMLElement>(LINE)].find((b) => hunk.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (!first) return;
    setStop(first);
    if (focus) first.focus({ preventScroll: true });
  }

  /** The stop the arrow keys go on from: the one with the keyboard, or, once
   *  Page Down has scrolled it out of view, the first one in view. */
  function indexInView(stops: HTMLElement[], from: HTMLElement): number {
    const at = stops.indexOf(from);
    const view = root?.parentElement?.getBoundingClientRect();
    const box = from.getBoundingClientRect();
    if (!view || (box.bottom >= view.top && box.top <= view.bottom)) return at;
    let low = 0;
    let high = stops.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (stops[mid].getBoundingClientRect().top < view.top) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  function diffKeydown(e: KeyboardEvent) {
    const from = asStop(e.target);
    if (!from || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      if (!picked && !composer) return;
      e.preventDefault();
      if (picked) picked = null;
      else onCancelComment?.();
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const stops = [...root!.querySelectorAll<HTMLElement>(STOPS)];
    if (e.shiftKey) {
      if (e.key.startsWith('Arrow')) pickTo(stops, from, e.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    const at = stops.indexOf(from);
    const seen = indexInView(stops, from);
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? stops.length - 1
      : seen !== at ? seen : at + (e.key === 'ArrowUp' ? -1 : 1);
    stops[to]?.focus();
  }

  /** Shift+Up/Down: take the next line on this side of the diff into the
   *  range Enter will comment on, or the last one out of it. */
  function pickTo(stops: HTMLElement[], from: HTMLElement, dir: 1 | -1) {
    const side = from.dataset.side;
    if (side !== 'old' && side !== 'new') return;
    let i = stops.indexOf(from) + dir;
    while (stops[i] && stops[i].dataset.side !== side) i += dir;
    const next = stops[i];
    if (!next) return;
    const start = picked?.from ?? Number(from.dataset.line);
    const line = Number(next.dataset.line);
    picked = { side, from: start, startLine: Math.min(start, line), endLine: Math.max(start, line) };
    pickedText = textOf(picked);
    next.focus();
  }

  function diffFocusin(e: FocusEvent) {
    const el = asStop(e.target);
    if (!el) return;
    setStop(el);
    // Moved on without Shift: the lines picked are no longer wanted.
    if (!picked) return;
    const head = picked.from === picked.startLine ? picked.endLine : picked.startLine;
    if (el.dataset.side !== picked.side || Number(el.dataset.line) !== head) picked = null;
  }

  function expand(gap: ContextGap, dir: 'up' | 'down' | 'all') {
    // The button can go with the lines it hid: the stop is then the first
    // of them (or, opened upwards, the one next to the hunk below).
    stopLine = { side: 'new', line: String(dir === 'up' ? gap.toNew : gap.fromNew) };
    onExpand?.(gap, dir);
  }

  const openComposer = () => root?.querySelector('[data-review-composer] textarea');
  const openEditBox = () => root?.querySelector('[data-review-comment] textarea');
  /** Back to the line a comment box or card was on, once it has gone. */
  function backToLine(at: { side: 'old' | 'new'; endLine: number } | null) {
    void keepFocus(() => at && lineButton(at.side, at.endLine), () => stop);
  }

  // Composer draft lives here so the textarea keeps its text across re-renders
  // of the surrounding diff (which happens on every live status refresh).
  let draft = $state('');
  let editingId = $state<string | null>(null);
  let editDraft = $state('');
  // The anchor the draft was typed against (not state: only compared).
  let draftAnchor: CommentAnchor | null = null;
  $effect(() => {
    // Reset the draft when the composer moves to a different anchor, but not
    // when Shift+click widens the range the draft is already about.
    const next = composer ? { side: composer.side, startLine: composer.startLine, endLine: composer.endLine } : null;
    const prev = draftAnchor;
    const widened = !!prev && !!next && prev.side === next.side
      && next.startLine <= prev.startLine && next.endLine >= prev.endLine;
    if (!widened) draft = '';
    draftAnchor = next;
  });

  function submitDraft() {
    const body = draft.trim();
    if (!body) return;
    const at = composer;
    onSaveComment?.(body);
    draft = '';
    backToLine(at);
  }
  function cancelDraft() {
    const at = composer;
    onCancelComment?.();
    backToLine(at);
  }
  function draftKeydown(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submitDraft(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelDraft(); }
  }
  function startEdit(c: ReviewComment) {
    editingId = c.id;
    editDraft = c.body;
    void moveFocus(openEditBox);
  }
  function commitEdit() {
    if (editingId && editDraft.trim()) onUpdateComment?.(editingId, editDraft.trim());
    endEdit();
  }
  function endEdit() {
    const at = comments.find((c) => c.id === editingId) ?? null;
    editingId = null;
    backToLine(at);
  }
  function removeComment(c: ReviewComment) {
    onRemoveComment?.(c.id);
    backToLine(c);
  }
  function editKeydown(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); commitEdit(); }
    else if (e.key === 'Escape') { e.preventDefault(); endEdit(); }
  }

  function gapLabel(gap: ContextGap): string {
    const n = gap.toNew - gap.fromNew + 1;
    if (n === Infinity) return 'More lines below';
    return `${n} hidden line${n === 1 ? '' : 's'}`;
  }
</script>

<!-- A conflict marker as git wrote it, uncoloured, then which side the lines
     it opens (below) or closes (above) come from. -->
{#snippet markerText(marker: ConflictMarker, text: string)}
  {@const label = conflictSideLabel(marker, conflict?.operation)}
  {text}{#if label}<span data-conflict-side class="ml-3 text-muted-foreground select-none break-normal">{marker === 'theirs' ? '↑' : '↓'} {label}</span>{/if}
{/snippet}

{#snippet expander(gap: ContextGap)}
  {@const n = gap.toNew - gap.fromNew + 1}
  <div data-expander class="flex items-center gap-1 text-micro text-cyan-300/80 bg-cyan-950/10 border-y border-cyan-900/20 px-2 py-0.5 select-none">
    {#if n <= EXPAND_STEP}
      <button tabindex="-1" onclick={() => expand(gap, 'all')} class="flex items-center gap-1 hover:text-cyan-200 px-1" title="Show {n} hidden lines">
        <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 9l4-4 4 4m0 6l-4 4-4-4"/></svg>
        {gapLabel(gap)}
      </button>
    {:else}
      <button tabindex="-1" onclick={() => expand(gap, 'down')} class="hover:text-cyan-200 px-1" title="Show {EXPAND_STEP} more lines below the previous hunk" aria-label="Expand down">
        <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
      </button>
      {#if n !== Infinity}
        <button tabindex="-1" onclick={() => expand(gap, 'up')} class="hover:text-cyan-200 px-1" title="Show {EXPAND_STEP} more lines above the next hunk" aria-label="Expand up">
          <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7"/></svg>
        </button>
      {/if}
      <span class="ml-1">{gapLabel(gap)}</span>
      <button tabindex="-1" onclick={() => expand(gap, 'all')} class="hover:text-cyan-200 px-1 ml-1" title="Show all hidden lines">all</button>
    {/if}
  </div>
{/snippet}

{#snippet addButton(side: 'old' | 'new', lineNum: number | undefined, text: string)}
  {#if canComment && lineNum !== undefined}
    <button
      onclick={(e) => {
        onAddComment?.({ side, lineNum, text, shiftKey: e.shiftKey, range: picked ?? undefined });
        picked = null;
        // Not `autofocus`: Svelte skips it while anything has the
        // keyboard, here this button.
        void moveFocus(openComposer);
      }}
      tabindex="-1"
      data-side={side}
      data-line={lineNum}
      class="diff-add-comment absolute left-0 top-0 h-full w-6 flex items-center justify-center bg-primary text-primary-foreground text-caption leading-none opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100"
      title="Add a review comment on this line (for several lines, hold Shift and press Up or Down first, or shift-click to extend the open comment)"
      aria-label="Add comment on line {lineNum}"
    >+</button>
  {/if}
{/snippet}

{#snippet commentCards(side: 'old' | 'new', lineNum: number | undefined)}
  {#each commentsAt(side, lineNum) as c (c.id)}
    <div data-review-comment class="my-1 mx-2 border border-primary/30 bg-card/80 text-xs font-sans">
      <div class="flex items-center gap-2 px-2 py-1 border-b border-border/40 text-micro text-muted-foreground">
        <span>Line {c.startLine === c.endLine ? c.startLine : `${c.startLine}–${c.endLine}`}{c.side === 'old' ? ' (removed)' : ''}</span>
        <span class="ml-auto flex items-center gap-2">
          <Button size="inline" variant="quiet" onclick={() => startEdit(c)}>edit</Button>
          <Button size="inline" variant="quiet-destructive" onclick={() => removeComment(c)}>delete</Button>
        </span>
      </div>
      {#if editingId === c.id}
        <div class="p-2 space-y-1">
          <textarea bind:value={editDraft} aria-label="Edit comment" onkeydown={editKeydown} rows="2" class="w-full text-xs bg-background/60 border border-border/50 px-2 py-1 focus:outline-none focus:border-primary resize-y"></textarea>
          <div class="flex gap-1 justify-end">
            <Button size="2xs" variant="subtle" onclick={endEdit}>Cancel</Button>
            <Button size="2xs" onclick={commitEdit}>Save</Button>
          </div>
        </div>
      {:else}
        <div class="px-2 py-1.5 whitespace-pre-wrap text-foreground/90">{c.body}</div>
      {/if}
    </div>
  {/each}
{/snippet}

{#snippet composerBox(side: 'old' | 'new', lineNum: number | undefined)}
  {#if composerAt(side, lineNum) && composer}
    <div data-review-composer class="my-1 mx-2 border border-primary/50 bg-card text-xs font-sans p-2 space-y-1">
      <div class="text-micro text-muted-foreground">
        Comment on line {composer.startLine === composer.endLine ? composer.startLine : `${composer.startLine}–${composer.endLine}`}
        <span>· shift-click another line's + to extend</span>
      </div>
      <textarea
        bind:value={draft}
        onkeydown={draftKeydown}
        rows="2"
        aria-label="Review comment"
        placeholder="What should the agent change here?"
        class="w-full text-xs bg-background/60 border border-border/50 px-2 py-1 placeholder:text-muted-foreground focus:outline-none focus:border-primary resize-y"
      ></textarea>
      <div class="flex items-center gap-1 justify-end">
        <span class="text-micro text-muted-foreground mr-auto">Ctrl+Enter to add</span>
        <Button size="2xs" variant="subtle" onclick={cancelDraft}>Cancel</Button>
        <Button size="2xs" onclick={submitDraft} disabled={!draft.trim()}>Add comment</Button>
      </div>
    </div>
  {/if}
{/snippet}

{#if lines.length > 0}
  {#if sideBySide}
    <!-- Keys pressed on the buttons in it. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div bind:this={root} onkeydown={diffKeydown} onfocusin={diffFocusin} class="overflow-x-auto overflow-y-auto text-xs font-mono" style:max-height={maxHeight}>
      <table class="w-full border-collapse table-fixed">
        <colgroup>
          <col class="w-8" />
          <col class="w-[calc(50%-1rem)]" />
          <col class="w-8" />
          <col class="w-[calc(50%-1rem)]" />
        </colgroup>
        <tbody>
          {#each rows as row, i (i)}
            {#if row.type === 'hunk'}
              <tr data-hunk="true">
                <td colspan="4" class="text-cyan-400 bg-cyan-950/20 px-2 py-0.5">{row.hunkText}</td>
              </tr>
            {:else if row.type === 'expander'}
              {#if onExpand && row.gap}
                <tr><td colspan="4" class="p-0">{@render expander(row.gap)}</td></tr>
              {/if}
            {:else}
              {@const side: 'old' | 'new' = row.right ? 'new' : 'old'}
              {@const anchorNum = row.right ? row.right.lineNum : row.left?.lineNum}
              {@const anchorText = row.right ? row.right.text : row.left?.text ?? ''}
              {@const inRange = inComposerRange(side, anchorNum)}
              <!-- A removed line paired with an added one: the row anchors on
                   the added line, but comments made on the removed one in
                   the unified view belong here too. -->
              {@const pairedOld = row.type !== 'context' && row.right ? row.left?.lineNum : undefined}
              {#if row.type === 'context'}
                <tr class="group/line {inRange ? 'outline outline-1 outline-primary/60' : ''}">
                  <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top relative">{@render addButton(side, anchorNum, anchorText)}{row.left?.lineNum ?? ''}</td>
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
                  <td class="text-muted-foreground px-2 border-r border-border/30 whitespace-pre-wrap break-all align-top">{#if row.left}{@html hl(row.left.text)}{/if}</td>
                  <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top">{row.right?.lineNum ?? ''}</td>
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
                  <td class="text-muted-foreground px-2 whitespace-pre-wrap break-all align-top">{#if row.right}{@html hl(row.right.text)}{/if}</td>
                </tr>
              {:else}
                {@const marker = markerAt(row.right?.lineNum)}
                <tr class="group/line {inRange ? 'outline outline-1 outline-primary/60' : ''}">
                  <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top relative {row.left ? 'bg-red-950/30' : ''}">{@render addButton(side, anchorNum, anchorText)}{row.left?.lineNum ?? ''}</td>
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
                  <td class="diff-del px-2 border-r border-border/30 whitespace-pre-wrap break-all align-top {row.left ? 'bg-red-950/30 text-red-300' : ''}">{#if row.left}{@html hl(row.left.text, row.leftRanges)}{/if}</td>
                  {#if marker && row.right}
                    <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top bg-amber-500/10">{row.right.lineNum}</td>
                    <td data-conflict-marker={marker} class="px-2 whitespace-pre-wrap break-all align-top bg-amber-500/10 text-amber-300">{@render markerText(marker, row.right.text)}</td>
                  {:else}
                    <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top {row.right ? 'bg-green-950/30' : ''}">{row.right?.lineNum ?? ''}</td>
                    <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
                    <td class="diff-add px-2 whitespace-pre-wrap break-all align-top {row.right ? 'bg-green-950/30 text-green-300' : ''}">{#if row.right}{@html hl(row.right.text, row.rightRanges)}{/if}</td>
                  {/if}
                </tr>
              {/if}
              {#if commentsAt(side, anchorNum).length > 0 || composerAt(side, anchorNum) || commentsAt('old', pairedOld).length > 0 || composerAt('old', pairedOld)}
                <tr><td colspan="4" class="p-0">{@render commentCards('old', pairedOld)}{@render composerBox('old', pairedOld)}{@render commentCards(side, anchorNum)}{@render composerBox(side, anchorNum)}</td></tr>
              {/if}
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <!-- Keys pressed on the buttons in it. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div bind:this={root} onkeydown={diffKeydown} onfocusin={diffFocusin} class="overflow-x-auto overflow-y-auto text-xs font-mono" style:max-height={maxHeight}>
      {#each lines as line, idx (idx)}
        {#if line.type === 'hunk'}
          <div data-hunk="true" class="text-cyan-400 bg-cyan-950/20 px-2 py-0.5">{line.text}</div>
        {:else if line.type === 'expander'}
          {#if onExpand && line.gap}{@render expander(line.gap)}{/if}
        {:else if line.type === 'add' || line.type === 'del' || line.type === 'context'}
          {@const side: 'old' | 'new' = line.type === 'del' ? 'old' : 'new'}
          {@const num = line.type === 'del' ? (line.oldLineNum ?? line.lineNum) : (line.newLineNum ?? line.lineNum)}
          {@const inRange = inComposerRange(side, num)}
          {@const marker = line.type === 'add' ? markerAt(num) : undefined}
          {#if marker}
            <div data-conflict-marker={marker} class="group/line relative flex bg-amber-500/10 text-amber-300 px-2 {inRange ? 'outline outline-1 outline-primary/60' : ''}">
              {@render addButton(side, num, line.text)}
              <span class="shrink-0 w-8 text-right text-muted-foreground mr-2 select-none">{num ?? ''}</span>
              <span class="shrink-0 select-none mr-1">+</span>
              <span class="flex-1 min-w-0 whitespace-pre-wrap break-all">{@render markerText(marker, line.text)}</span>
            </div>
          {:else if line.type === 'add'}
            <div class="group/line relative flex bg-green-950/30 text-green-300 px-2 diff-add {inRange ? 'outline outline-1 outline-primary/60' : ''}">
              {@render addButton(side, num, line.text)}
              <span class="shrink-0 w-8 text-right text-muted-foreground mr-2 select-none">{num ?? ''}</span>
              <span class="shrink-0 text-green-500 select-none mr-1">+</span>
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
              <span class="flex-1 min-w-0 whitespace-pre-wrap break-all">{@html hl(line.text, intraline.get(idx))}</span>
            </div>
          {:else if line.type === 'del'}
            <div class="group/line relative flex bg-red-950/30 text-red-300 px-2 diff-del {inRange ? 'outline outline-1 outline-primary/60' : ''}">
              {@render addButton(side, num, line.text)}
              <span class="shrink-0 w-8 text-right text-muted-foreground mr-2 select-none">{num ?? ''}</span>
              <span class="shrink-0 text-red-500 select-none mr-1">-</span>
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
              <span class="flex-1 min-w-0 whitespace-pre-wrap break-all">{@html hl(line.text, intraline.get(idx))}</span>
            </div>
          {:else}
            <div class="group/line relative flex text-muted-foreground px-2 {inRange ? 'outline outline-1 outline-primary/60' : ''}">
              {@render addButton(side, num, line.text)}
              <span class="shrink-0 w-8 text-right text-muted-foreground mr-2 select-none">{num ?? ''}</span>
              <span class="shrink-0 select-none mr-1">&nbsp;</span>
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
              <span class="flex-1 min-w-0 whitespace-pre-wrap break-all">{@html hl(line.text)}</span>
            </div>
          {/if}
          {@render commentCards(side, num)}
          {@render composerBox(side, num)}
        {/if}
      {/each}
    </div>
  {/if}
{/if}

<style>
  /* Intraline marks: stronger tint of the line colour, no text colour change. */
  .diff-add :global(mark.diff-mark) { background-color: rgb(34 197 94 / 0.32); color: inherit; }
  .diff-del :global(mark.diff-mark) { background-color: rgb(239 68 68 / 0.32); color: inherit; }
</style>
