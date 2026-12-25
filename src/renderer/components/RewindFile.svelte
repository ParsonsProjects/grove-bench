<script lang="ts">
  /** A file a rewind puts back (RewindDialog): its name and line counts, and
   *  what changed in it once clicked. */
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import DiffView from './DiffView.svelte';
  import { parseDiffLines } from '../lib/diff-parse.js';
  import { errorMessage } from '../../shared/error-message.js';
  import type { FileDiffResult, GitStatusEntry } from '../../shared/types.js';

  let { sessionId, uuid, file }: {
    sessionId: string;
    /** The message rewound to. */
    uuid: string;
    file: GitStatusEntry;
  } = $props();

  let open = $state(false);
  let diff = $state.raw<FileDiffResult | null>(null);
  let failed = $state('');
  let lines = $derived(diff?.kind === 'text' ? parseDiffLines(diff.patch) : []);
  let note = $derived(
    file.status === 'untracked' || file.status === 'added' ? 'new, will be removed'
      : file.status === 'deleted' ? 'deleted, will come back'
        : '',
  );

  async function toggle() {
    open = !open;
    if (!open || diff) return;
    failed = '';
    try {
      diff = await window.groveBench.getCheckpointFileDiff(sessionId, uuid, 'since', file.filePath);
    } catch (e) {
      failed = errorMessage(e, 'no reason given');
    }
  }
</script>

<button
  type="button"
  class="w-full min-w-0 flex items-center gap-2 px-2 py-1 text-left text-xs hover:bg-accent/50"
  aria-expanded={open}
  title={open ? 'Hide the change' : 'Show the change'}
  onclick={toggle}
>
  <ChevronRightIcon class="size-3 shrink-0 text-muted-foreground transition-transform {open ? 'rotate-90' : ''}" aria-hidden="true" />
  <span class="font-mono truncate min-w-0 text-foreground">{file.filePath}</span>
  {#if note}<span class="shrink-0 text-caption text-muted-foreground">{note}</span>{/if}
  <span class="ml-auto shrink-0 text-caption tabular-nums">
    {#if file.additions}<span class="text-green-400">+{file.additions}</span>{/if}
    {#if file.deletions}<span class="text-red-400">−{file.deletions}</span>{/if}
  </span>
</button>
{#if open}
  <div class="px-2 pb-2 text-xs text-muted-foreground">
    {#if failed}
      <p class="text-destructive" role="alert">Couldn't show this change: {failed}</p>
    {:else if !diff}
      <p role="status">Loading the change…</p>
    {:else if lines.length > 0}
      <DiffView {lines} sideBySide={false} maxHeight="12rem" filePath={file.filePath} deferHighlight />
    {:else}
      <p>{diff.kind === 'tooLarge' ? 'Too big to show here.' : diff.kind === 'text' ? 'No lines changed.' : 'Not a text file, so there are no lines to show.'}</p>
    {/if}
  </div>
{/if}
