<script lang="ts">
  import CopyButton from './CopyButton.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import DiffView from './DiffView.svelte';
  import { fullEditDiff, quickEditDiff } from '../lib/edit-diff.js';
  import LargeDiffNotice from './LargeDiffNotice.svelte';
  import OldThenNewNotice from './OldThenNewNotice.svelte';
  import { editSize } from '../lib/diff-highlight.js';
  import type { ToolView } from '../../shared/tool-view.js';
  import { isMarkdownFile } from '../../shared/attachments.js';
  import { openWorktreeFile } from '$lib/worktree-files.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { changesFocusStore } from '../stores/changesFocus.svelte.js';
  import { store as sessionStore } from '../stores/sessions.svelte.js';

  let {
    sessionId,
    view,
    result,
    pending,
    isError,
    summaryMode = false,
    headless = false,
  }: {
    sessionId: string;
    /** The edit call (see shared/tool-view.ts). */
    view: ToolView;
    result?: string;
    pending: boolean;
    isError?: boolean;
    summaryMode?: boolean;
    /** Only the body (output, diff, input): a Summary turn's step line
     *  already says what the call is (TurnStep). */
    headless?: boolean;
  } = $props();

  let sideBySide = $state(false);
  /** Summary's one line, opened to show the diff under it. */
  let summaryOpen = $state(false);
  let filePath = $derived(view.path || 'file');
  /** A whole-file write rather than replacements within the file. */
  let isWrite = $derived(!view.edits?.length && view.write !== undefined);

  /** A large edit waits for "Show edit": working it out in full and drawing
   *  every row would stall the window (quickEditDiff). */
  let quick = $derived(pending ? null : quickEditDiff(view, filePath));
  let shown = $state(false);
  let heldBack = $derived(!!quick?.large && !shown);
  /** "Compare line by line" was clicked: work it out in full. */
  let compared = $state(false);
  let diffEl = $state<HTMLElement>();
  /** "Show edit" and "Compare line by line" go once pressed: on to the edit. */
  const toDiff = () => void keepFocus(() => diffEl);

  let shownDiff = $derived(!quick || heldBack ? null : fullEditDiff(view, filePath, compared ? null : quick.diff));
  let diffLines = $derived(shownDiff?.lines ?? []);

  let copyContent = $derived(isWrite ? (view.write ?? '') : (view.edits ?? []).map((e) => e.newText).join('\n'));

  function openInEditor() {
    window.groveBench.openInEditor(sessionId, filePath).catch(() => {});
  }

  /** An edit that went through can be seen in full in the Changes tab: not
   *  one still running or failed, which changed nothing, nor in a thread
   *  without git, which has no Changes tab. */
  let canOpenInChanges = $derived(
    !!view.path && !pending && !isError && !sessionStore.sessions.find((s) => s.id === sessionId)?.noGit,
  );
  /** Main found it outside the thread's projects (another folder). */
  let outsideProjects = $state(false);
  async function openInChanges() {
    try {
      const where = await window.groveBench.locateChangedFile(sessionId, filePath);
      if (where) changesFocusStore.open(sessionId, where);
      else outsideProjects = true;
    } catch (err) {
      console.warn(`Could not find ${filePath} among the thread's projects:`, err);
    }
  }

  /** A Markdown file can be read as it renders, in the Focus panel. */
  let isMarkdown = $derived(isMarkdownFile(filePath));
  /** It's no longer in the worktree. */
  let gone = $state(false);
  async function preview() {
    try {
      gone = !(await openWorktreeFile(sessionId, filePath));
    } catch (err) {
      console.warn(`Could not preview ${filePath}:`, err);
    }
  }
</script>

{#if summaryMode}
  <div class="py-0.5 my-0.5 border-l-4 border-primary pl-3">
    <div class="flex items-center gap-2 text-xs group/diff-hdr">
      <span class="text-primary font-bold">{isWrite ? '+ new' : 'edit'}</span>
      <button
        onclick={openInEditor}
        class="text-foreground/80 hover:text-primary hover:underline cursor-pointer truncate"
        title="Open in editor"
      >{filePath}</button>
      {#if pending}
        <Pulse />
      {:else if isError}
        <span class="text-destructive">error</span>
      {:else}
        <!-- Offered without working the diff out: that waits for a click
             (quickEditDiff can take 50 ms an edit). -->
        <Button
          variant="quiet"
          size="inline"
          onclick={() => summaryOpen = !summaryOpen}
          class="ml-auto shrink-0 select-none"
          aria-expanded={summaryOpen}
          title={summaryOpen ? 'Hide the edit' : `Show the edit to ${filePath}`}
        >
          {summaryOpen ? 'hide' : 'show'}
        </Button>
        {#if canOpenInChanges}
          {@render openInChangesButton('shrink-0 select-none')}
        {/if}
      {/if}
    </div>
    {#if summaryOpen}
      <div class="mt-1">{@render diffBody()}</div>
    {/if}
  </div>
{:else}
  <div class={headless ? 'py-0.5' : 'py-1 my-1 border-l-4 border-primary pl-3'}>
    <!-- Header: headless, only the actions (the step's line names the file) -->
    <div class="flex items-center gap-2 text-xs mb-1 group/diff-hdr">
      {#if !headless}
        <span class="text-primary font-bold">{isWrite ? '+ new file' : 'edit'}</span>
        <button
          onclick={openInEditor}
          class="text-foreground/80 hover:text-primary hover:underline cursor-pointer"
          title="Open in editor"
        >{filePath}</button>
        <CopyButton text={filePath} class="opacity-0 group-hover/diff-hdr:opacity-100 focus-visible:opacity-100 shrink-0" />
      {/if}
      {#if pending && !headless}
        <Pulse />
      {:else if isError && !headless}
        <span class="text-destructive">error</span>
      {:else if heldBack || diffLines.length > 0}
        <div class="ml-auto flex items-center gap-3">
          <CopyButton text={copyContent} class="opacity-0 group-hover/diff-hdr:opacity-100 focus-visible:opacity-100" />
          {#if isMarkdown}
            <Button
              variant="quiet"
              size="inline"
              onclick={preview}
              disabled={gone}
              class="select-none"
              title={gone ? `${filePath} is no longer in the worktree` : 'Read the file as it is now, rendered, in the Focus panel'}
            >
              preview
            </Button>
          {/if}
          {#if canOpenInChanges}
            {@render openInChangesButton('select-none')}
          {/if}
          {#if !isWrite && diffLines.length > 0}
            <Button
              variant="quiet"
              size="inline"
              onclick={() => sideBySide = !sideBySide}
              class="select-none"
            >
              {sideBySide ? 'unified' : 'side-by-side'}
            </Button>
          {/if}
        </div>
      {/if}
    </div>

    {@render diffBody()}

    {#if isError && result}
      <div class="text-xs text-destructive mt-1">{result}</div>
    {/if}
  </div>
{/if}

{#snippet openInChangesButton(cls: string)}
  <Button
    variant="quiet"
    size="inline"
    onclick={openInChanges}
    disabled={outsideProjects}
    class={cls}
    title={outsideProjects
      ? `${filePath} isn't in this thread's projects, so the Changes tab doesn't have it`
      : "Show this file's whole change in the Changes tab"}
  >
    open in Changes
  </Button>
{/snippet}

{#snippet diffBody()}
  {#if heldBack}
    <LargeDiffNotice kind="edit" size={editSize(view)} label={view.path ? `Show edit to ${view.path}` : undefined} onShow={() => { shown = true; toDiff(); }} />
  {:else}
    {#if shownDiff && !shownDiff.linedUp}<OldThenNewNotice diff={shownDiff} label={view.path ? `Compare edit to ${view.path} line by line` : undefined} onCompare={() => { compared = true; toDiff(); }} />{/if}
    <div bind:this={diffEl} tabindex="-1"><DiffView lines={diffLines} {sideBySide} {filePath} deferHighlight /></div>
  {/if}
{/snippet}
