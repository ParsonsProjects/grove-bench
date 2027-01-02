<script lang="ts" module>
  import { untrack } from 'svelte';
  import type { CommentActions, CommentAnchor, CommentPlace, DiffLine, SideBySideRow, ContextGap, Placed, ReviewComment, ReviewDraft } from '../lib/diff-types.js';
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
  import { EXPAND_ALL_MAX, EXPAND_STEP } from '../lib/diff-context.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { visibleCode } from '../lib/visible-text.js';
  import ReviewCommentCard from './ReviewCommentCard.svelte';
  import { conflictMarkers, conflictSideLabel, type ConflictMarker } from '../lib/conflict-markers.js';
  import type { GitOperation } from '../../shared/types.js';

  let {
    lines: givenLines,
    sideBySide = false,
    maxHeight = '400px',
    filePath = '',
    deferHighlight = false,
    onExpand,
    comments = [],
    drafts = [],
    commentActions,
    onAddComment,
    onEscape,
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
    /** Review comments for this file, each drawn under the last of its lines. */
    comments?: Placed<ReviewComment>[];
    /** Open comment boxes, drawn the same way: a new comment's, or in place
     *  of the text of the one it changes. */
    drafts?: Placed<ReviewDraft>[];
    commentActions?: CommentActions;
    /** Called from the line gutter "+" button; `shiftKey` asks to extend the open box's range,
     *  `range` gives the lines picked with Shift and the arrow keys. */
    onAddComment?: (anchor: { side: 'old' | 'new'; lineNum: number; shiftKey: boolean; range?: CommentAnchor }) => void;
    /** Escape on a line, with nothing picked. */
    onEscape?: () => void;
    /** Set for a file git stopped on: its conflict markers show in amber,
     *  each side named for what is under way. */
    conflict?: { operation?: GitOperation } | null;
  } = $props();

  /** As drawn: characters that hide or reorder text are codes. */
  let lines = $derived(givenLines.map((l) => {
    const text = visibleCode(l.text);
    return text === l.text ? l : { ...l, text };
  }));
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

  interface Note { comment?: ReviewComment; draft?: ReviewDraft; place: CommentPlace }
  /** The comments and open boxes under each line, by side and line number. */
  let notes = $derived.by(() => {
    const at = new Map<string, Note[]>();
    const add = (side: 'old' | 'new', note: Note) => {
      if (note.place.at !== 'here') return;
      const line = `${side} ${note.place.endLine}`;
      at.set(line, [...(at.get(line) ?? []), note]);
    };
    const changing = new Map(drafts.map(({ item }) => [item.commentId, item]));
    for (const { item, place } of comments) add(item.side, { comment: item, draft: changing.get(item.id), place });
    for (const { item, place } of drafts) if (!item.commentId) add(item.side, { draft: item, place });
    return at;
  });
  const notesAt = (side: 'old' | 'new', lineNum: number | undefined) =>
    lineNum === undefined ? [] : notes.get(`${side} ${lineNum}`) ?? [];
  /** Lines to outline: the ones picked, else those an open box is about. */
  let outlined = $derived.by((): CommentAnchor[] => {
    if (picked) return [picked];
    return drafts.flatMap(({ item, place }) => (place.at === 'here' ? [{ side: item.side, startLine: place.startLine, endLine: place.endLine }] : []));
  });
  const isOutlined = (side: 'old' | 'new', lineNum: number | undefined) =>
    lineNum !== undefined && outlined.some((r) => r.side === side && lineNum >= r.startLine && lineNum <= r.endLine);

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
  /** The keyboard was in the diff before it was redrawn. */
  let hadKeyboard = false;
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

  /** The "+" of a line, which has the keyboard when the line does. */
  export function lineButton(side: string, line: number | string | undefined): HTMLElement | null {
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
    // Not in a comment box: whoever has the box goes back to that.
    hadKeyboard = !!root?.contains(document.activeElement) && !document.activeElement?.matches('textarea');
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
    if (hadKeyboard) void keepFocus(() => stop);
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
      if (!picked && drafts.length === 0) return;
      e.preventDefault();
      if (picked) picked = null;
      else onEscape?.();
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

  function gapLabel(gap: ContextGap): string {
    const n = gap.toNew - gap.fromNew + 1;
    if (n === Infinity) return 'More lines below';
    return `${n} hidden line${n === 1 ? '' : 's'}`;
  }

  /** As much of a line's code as a name needs to tell it from the next. */
  function spokenCode(text: string): string {
    const code = text.trim();
    return !code ? 'blank' : code.length > 80 ? `${code.slice(0, 80).trimEnd()}…` : code;
  }

  /** Said as the keyboard comes into the diff. */
  const rootRole = $derived(canComment ? { role: 'group', 'aria-label': 'Lines of the diff', 'aria-description': 'Up and Down go through the lines, and Enter comments on one. For several lines, hold Shift and press Up or Down first.' } : {});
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
      <button tabindex="-1" onclick={() => expand(gap, 'all')} class="hover:text-cyan-200 px-1 ml-1" title={n > EXPAND_ALL_MAX ? `Show up to ${EXPAND_ALL_MAX} of the hidden lines` : 'Show all hidden lines'}>{n > EXPAND_ALL_MAX ? `next ${EXPAND_ALL_MAX}` : 'all'}</button>
    {/if}
  </div>
{/snippet}

<!-- `kind` and `text` name the line to a screen reader, and `was` is the removed
     line beside it. The tooltip is on the box around the button: on the button
     it would be read out after every line, and the diff says it once. -->
{#snippet addButton(side: 'old' | 'new', lineNum: number | undefined, kind: 'added ' | 'removed ' | '', text: string, was?: string)}
  {#if canComment && lineNum !== undefined}
    <span class="absolute left-0 top-0 h-full w-6" title="Add a review comment on this line (for several lines, hold Shift and press Up or Down first, or shift-click to extend the open comment)">
      <button
        onclick={(e) => {
          onAddComment?.({ side, lineNum, shiftKey: e.shiftKey, range: picked ?? undefined });
          picked = null;
        }}
        tabindex="-1"
        data-side={side}
        data-line={lineNum}
        class="diff-add-comment size-full flex items-center justify-center bg-primary text-primary-foreground text-caption leading-none opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100"
        aria-label="Comment on {kind}line {lineNum}: {spokenCode(text)}{was === undefined ? '' : `, was: ${spokenCode(was)}`}"
      >+</button>
    </span>
  {/if}
{/snippet}

{#snippet notesUnder(side: 'old' | 'new', lineNum: number | undefined)}
  {#each notesAt(side, lineNum) as { comment, draft, place } (comment?.id ?? draft?.id)}
    <ReviewCommentCard {comment} {draft} {place} actions={commentActions} />
  {/each}
{/snippet}

<!-- data-code marks what find looks in (lib/diff-find.ts): a line's code, once
     where both sides have it. -->
{#if lines.length > 0}
  {#if sideBySide}
    <!-- Keys pressed on the buttons in it. -->
    <div bind:this={root} {...rootRole} onkeydown={diffKeydown} onfocusin={diffFocusin} class="overflow-x-auto overflow-y-auto text-xs font-mono" style:max-height={maxHeight}>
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
              {@const inRange = isOutlined(side, anchorNum)}
              <!-- A removed line paired with an added one: the row anchors on
                   the added line, but comments made on the removed one in
                   the unified view belong here too. -->
              {@const pairedOld = row.type !== 'context' && row.right ? row.left?.lineNum : undefined}
              {#if row.type === 'context'}
                <tr class="group/line {inRange ? 'outline outline-1 outline-primary/60' : ''}">
                  <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top relative">{@render addButton(side, anchorNum, '', row.right?.text ?? '')}{row.left?.lineNum ?? ''}</td>
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
                  <td class="text-muted-foreground px-2 border-r border-border/30 whitespace-pre-wrap break-all align-top">{#if row.left}{@html hl(row.left.text)}{/if}</td>
                  <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top">{row.right?.lineNum ?? ''}</td>
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
                  <td data-code class="text-muted-foreground px-2 whitespace-pre-wrap break-all align-top">{#if row.right}{@html hl(row.right.text)}{/if}</td>
                </tr>
              {:else}
                {@const marker = markerAt(row.right?.lineNum)}
                <tr class="group/line {inRange ? 'outline outline-1 outline-primary/60' : ''}">
                  <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top relative {row.left ? 'bg-red-950/30' : ''}">{@render addButton(side, anchorNum, row.right ? 'added ' : 'removed ', (row.right ?? row.left)?.text ?? '', row.right ? row.left?.text : undefined)}{row.left?.lineNum ?? ''}</td>
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
                  <td data-code class="diff-del px-2 border-r border-border/30 whitespace-pre-wrap break-all align-top {row.left ? 'bg-red-950/30 text-red-300' : ''}">{#if row.left}{@html hl(row.left.text, row.leftRanges)}{/if}</td>
                  {#if marker && row.right}
                    <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top bg-amber-500/10">{row.right.lineNum}</td>
                    <td data-code data-conflict-marker={marker} class="px-2 whitespace-pre-wrap break-all align-top bg-amber-500/10 text-amber-300">{@render markerText(marker, row.right.text)}</td>
                  {:else}
                    <td class="w-8 text-right text-muted-foreground pr-2 select-none align-top {row.right ? 'bg-green-950/30' : ''}">{row.right?.lineNum ?? ''}</td>
                    <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
                    <td data-code class="diff-add px-2 whitespace-pre-wrap break-all align-top {row.right ? 'bg-green-950/30 text-green-300' : ''}">{#if row.right}{@html hl(row.right.text, row.rightRanges)}{/if}</td>
                  {/if}
                </tr>
              {/if}
              {#if notesAt(side, anchorNum).length > 0 || notesAt('old', pairedOld).length > 0}
                <tr><td colspan="4" class="p-0">{@render notesUnder('old', pairedOld)}{@render notesUnder(side, anchorNum)}</td></tr>
              {/if}
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <!-- Keys pressed on the buttons in it. -->
    <div bind:this={root} {...rootRole} onkeydown={diffKeydown} onfocusin={diffFocusin} class="overflow-x-auto overflow-y-auto text-xs font-mono" style:max-height={maxHeight}>
      {#each lines as line, idx (idx)}
        {#if line.type === 'hunk'}
          <div data-hunk="true" class="text-cyan-400 bg-cyan-950/20 px-2 py-0.5">{line.text}</div>
        {:else if line.type === 'expander'}
          {#if onExpand && line.gap}{@render expander(line.gap)}{/if}
        {:else if line.type === 'add' || line.type === 'del' || line.type === 'context'}
          {@const side: 'old' | 'new' = line.type === 'del' ? 'old' : 'new'}
          {@const num = line.type === 'del' ? (line.oldLineNum ?? line.lineNum) : (line.newLineNum ?? line.lineNum)}
          {@const inRange = isOutlined(side, num)}
          {@const marker = line.type === 'add' ? markerAt(num) : undefined}
          {#if marker}
            <div data-conflict-marker={marker} class="group/line relative flex bg-amber-500/10 text-amber-300 px-2 {inRange ? 'outline outline-1 outline-primary/60' : ''}">
              {@render addButton(side, num, 'added ', line.text)}
              <span class="shrink-0 w-8 text-right text-muted-foreground mr-2 select-none">{num ?? ''}</span>
              <span class="shrink-0 select-none mr-1">+</span>
              <span data-code class="flex-1 min-w-0 whitespace-pre-wrap break-all">{@render markerText(marker, line.text)}</span>
            </div>
          {:else if line.type === 'add'}
            <div class="group/line relative flex bg-green-950/30 text-green-300 px-2 diff-add {inRange ? 'outline outline-1 outline-primary/60' : ''}">
              {@render addButton(side, num, 'added ', line.text)}
              <span class="shrink-0 w-8 text-right text-muted-foreground mr-2 select-none">{num ?? ''}</span>
              <span class="shrink-0 text-green-500 select-none mr-1">+</span>
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
              <span data-code class="flex-1 min-w-0 whitespace-pre-wrap break-all">{@html hl(line.text, intraline.get(idx))}</span>
            </div>
          {:else if line.type === 'del'}
            <div class="group/line relative flex bg-red-950/30 text-red-300 px-2 diff-del {inRange ? 'outline outline-1 outline-primary/60' : ''}">
              {@render addButton(side, num, 'removed ', line.text)}
              <span class="shrink-0 w-8 text-right text-muted-foreground mr-2 select-none">{num ?? ''}</span>
              <span class="shrink-0 text-red-400 select-none mr-1">-</span>
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
              <span data-code class="flex-1 min-w-0 whitespace-pre-wrap break-all">{@html hl(line.text, intraline.get(idx))}</span>
            </div>
          {:else}
            <div class="group/line relative flex text-muted-foreground px-2 {inRange ? 'outline outline-1 outline-primary/60' : ''}">
              {@render addButton(side, num, '', line.text)}
              <span class="shrink-0 w-8 text-right text-muted-foreground mr-2 select-none">{num ?? ''}</span>
              <span class="shrink-0 select-none mr-1">&nbsp;</span>
              <!-- eslint-disable-next-line svelte/no-at-html-tags -- hl() escapes the line, or highlight.js does -->
              <span data-code class="flex-1 min-w-0 whitespace-pre-wrap break-all">{@html hl(line.text)}</span>
            </div>
          {/if}
          {@render notesUnder(side, num)}
        {/if}
      {/each}
    </div>
  {/if}
{/if}

<style>
  /* Intraline marks: stronger tint of the line colour. The text keeps its
     colour, or takes a stronger one of the same hue where the tint leaves too
     little contrast (--hl-mark, globals.css). */
  .diff-add :global(mark.diff-mark) { background-color: rgb(34 197 94 / 0.32); color: var(--hl-mark, inherit); }
  .diff-del :global(mark.diff-mark) { background-color: rgb(239 68 68 / 0.32); color: var(--hl-mark, inherit); }
</style>
