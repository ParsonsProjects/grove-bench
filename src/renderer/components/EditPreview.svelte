<script lang="ts">
  /** One file's proposed change in a permission prompt: its diff, held back
   *  when it's large and cut off when it's long. */
  import ClippedPreview from './ClippedPreview.svelte';
  import DiffView from './DiffView.svelte';
  import LargeDiffNotice from './LargeDiffNotice.svelte';
  import OldThenNewNotice from './OldThenNewNotice.svelte';
  import { editSize } from '../lib/diff-highlight.js';
  import { fullEditDiff, quickEditDiff } from '../lib/edit-diff.js';
  import { visibleText } from '../lib/visible-text.js';
  import { keepFocus } from '$lib/return-focus.js';
  import type { ToolFileEdit, ToolView } from '../../shared/tool-view.js';

  let { file, sideBySide, shown = $bindable(false) }: {
    file: ToolFileEdit;
    sideBySide: boolean;
    /** Its lines show, rather than a "Show edit" button. */
    shown?: boolean;
  } = $props();

  let view = $derived<ToolView>({ kind: 'edit', ...file });
  let name = $derived(visibleText(file.path));
  /** A large edit waits for "Show edit", as in the thread (quickEditDiff);
   *  the decision buttons work either way. */
  let quickDiff = $derived(quickEditDiff(view, file.path));
  let editShown = $state(false);
  let heldBack = $derived(quickDiff.large && !editShown);
  /** "Compare line by line" was clicked: work it out in full. */
  let compared = $state(false);
  let diffEl = $state<HTMLElement>();
  /** "Show edit" and "Compare line by line" go once pressed: on to the edit. */
  const toDiff = () => void keepFocus(() => diffEl);
  let diff = $derived(heldBack ? null : fullEditDiff(view, file.path, compared ? null : quickDiff.diff));
  let lines = $derived((diff?.lines ?? []).map((l) => ({ ...l, text: visibleText(l.text) })));
  let everyMatch = $derived(file.edits?.filter((e) => e.everyMatch).length ?? 0);

  $effect(() => { shown = lines.length > 0; });
</script>

{#if everyMatch > 0}
  <div class="text-xs text-muted-foreground mt-1">
    {file.edits?.length === 1 ? 'Replaces every match in the file, not just one.' : `${everyMatch} of these ${file.edits?.length} replacements change every match in the file.`}
  </div>
{/if}
{#if heldBack}
  <div class="mt-1">
    <LargeDiffNotice kind="edit" size={editSize(view)} label={name ? `Show edit to ${name}` : 'Show edit'} onShow={() => { editShown = true; toDiff(); }} />
  </div>
{:else if lines.length > 0}
  <div class="mt-1" bind:this={diffEl} tabindex="-1">
    {#if diff && !diff.linedUp}<OldThenNewNotice {diff} label={name ? `Compare edit to ${name} line by line` : undefined} onCompare={() => { compared = true; toDiff(); }} />{/if}
    <ClippedPreview what="edit">
      {#snippet children(maxHeight)}
        <DiffView {lines} {sideBySide} {maxHeight} filePath={file.path} deferHighlight />
      {/snippet}
    </ClippedPreview>
  </div>
{/if}
