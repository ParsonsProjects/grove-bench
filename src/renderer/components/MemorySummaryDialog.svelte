<script lang="ts">
  /** What the last compaction changed, with its Undo. */
  import { memoryStore } from '../stores/memory.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import DiffView from './DiffView.svelte';
  import OldThenNewNotice from './OldThenNewNotice.svelte';
  import { fullEditDiff, type EditDiff } from '../lib/edit-diff.js';
  import { ipcErrorText } from '../lib/mcp-errors.js';
  import type { MemoryCompactionStatus } from '../../shared/types.js';
  import { Badge, type BadgeTone } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { keepFocus } from '../lib/return-focus.js';

  let { status, repo, onclose, onkeep, back }: {
    status: MemoryCompactionStatus;
    repo: string;
    /** Closed without a decision: Undo is still offered from the panel. */
    onclose: () => void;
    /** Keep the changes, which gives up Undo. */
    onkeep: () => void;
    /** Takes the keyboard on closing if what had it before (the run's
     *  Cancel, Review) is gone. */
    back: () => HTMLElement | null;
  } = $props();

  let keepButton = $state<HTMLElement | null>(null);

  interface Row { label: string; tone: BadgeTone; path: string; reason?: string }
  /** Every file the run touched. One that was described and then merged is
   *  listed once, for the merge. */
  const rows = $derived.by<Row[]>(() => {
    const changes = status.changes ?? [];
    const merged = new Set(changes.map((c) => c.path));
    return [
      ...changes.map((c): Row => ({
        label: c.action === 'delete' ? 'removed' : 'rewritten',
        tone: c.action === 'delete' ? 'danger' : 'primary',
        path: c.path,
        reason: c.reason,
      })),
      ...(status.describedFiles ?? []).filter((p) => !merged.has(p)).map((path): Row => ({ label: 'described', tone: 'neutral', path })),
      ...(status.archivedNotes ?? []).map((path): Row => ({ label: 'archived', tone: 'muted', path })),
    ];
  });
  /** The file whose changes are shown, from the run's snapshot to now. */
  let viewing = $state.raw<{ path: string; diff?: EditDiff; error?: string } | null>(null);

  async function view(path: string) {
    if (viewing?.path === path) {
      viewing = null;
      return;
    }
    const shown = { path };
    viewing = shown;
    const answer = await changesTo(path).catch((e: unknown) => ({ error: `Couldn't read it: ${ipcErrorText(e)}` }));
    // Another file may have been asked for since.
    if (viewing === shown) viewing = { path, ...answer };
  }

  async function changesTo(path: string): Promise<{ diff: EditDiff }> {
    const [before, now] = await Promise.all([
      window.groveBench.memoryReadBackupFile(repo, status.backupId ?? '', path),
      window.groveBench.memoryRead(repo, path),
    ]);
    return { diff: fullEditDiff({ kind: 'edit', edits: [{ oldText: before ?? '', newText: now ?? '' }] }, path, null) };
  }

  const archived = $derived(status.archivedNotes?.length ?? 0);
  const rejected = $derived(status.rejectedMerges ?? 0);
</script>

<Dialog.Root open={true} onOpenChange={(o) => { if (!o) onclose(); }}>
  <!-- Starts on Keep changes, not on Undo, so a stray key changes nothing. -->
  <Dialog.Content
    class="sm:max-w-lg max-h-[90vh] flex flex-col"
    onOpenAutoFocus={(e: Event) => { e.preventDefault(); keepButton?.focus(); }}
    onCloseAutoFocus={() => void keepFocus(back)}
  >
    <Dialog.Header>
      <Dialog.Title>Memory compacted</Dialog.Title>
      <Dialog.Description>
        {store.repoDisplayName(repo)}: {status.filesChanged.length} {status.filesChanged.length === 1 ? 'file' : 'files'} changed.
        Undo puts back what this run changed.{archived > 0 ? " It doesn't bring back archived notes." : ''}
        It goes when Grove Bench restarts or another run changes something, in any project. Backups can still restore the files then.
      </Dialog.Description>
    </Dialog.Header>

    {#if memoryStore.undoError}
      <Notice tone="danger"><p>{memoryStore.undoError}</p></Notice>
    {/if}
    {#if status.error || status.skippedReason === 'cancelled'}
      <Notice tone="warning"><p>Stopped early: {status.error ?? 'cancelled'}. What was already done is listed below.</p></Notice>
    {/if}

    <ul class="flex min-h-0 flex-1 flex-col gap-1 overflow-auto" aria-label="Files changed">
      {#each rows as row (`${row.label}:${row.path}`)}
        <li class="px-2 py-1.5 bg-card border border-border">
          <div class="flex items-start gap-2 text-sm">
            <Badge tone={row.tone} class="w-18 shrink-0 justify-center">{row.label}</Badge>
            <span class="min-w-0 flex-1 text-foreground break-words">{row.path}</span>
            <!-- An archived note was only moved, and backups don't hold it. -->
            {#if status.backupId && row.label !== 'archived'}
              {@const open = viewing?.path === row.path}
              <Button size="2xs" variant="link" aria-expanded={open} aria-label="{open ? 'Hide' : 'View'} what changed in {row.path}" onclick={() => view(row.path)}>
                {open ? 'Hide' : 'View'}
              </Button>
            {/if}
          </div>
          {#if row.reason}<p class="text-xs text-muted-foreground mt-0.5">{row.reason}</p>{/if}
          {#if viewing?.path === row.path}
            {#if viewing.error}
              <p class="text-xs text-destructive mt-1" role="alert">{viewing.error}</p>
            {:else if !viewing.diff}
              <p class="text-xs text-muted-foreground mt-1" role="status">Loading...</p>
            {:else if viewing.diff.lines.length === 0}
              <p class="text-xs text-muted-foreground mt-1">It's back as it was before the run.</p>
            {:else}
              <div class="mt-1">
                {#if !viewing.diff.linedUp}<OldThenNewNotice diff={viewing.diff} onCompare={() => {}} />{/if}
                <DiffView lines={viewing.diff.lines} filePath={row.path} maxHeight="15rem" />
              </div>
            {/if}
          {/if}
        </li>
      {/each}
    </ul>

    {#if rejected || status.tooLarge?.length || status.remainingGroups}
      <div class="space-y-1 text-xs text-muted-foreground">
        {#if rejected}
          <p>{rejected} {rejected === 1 ? 'merge was' : 'merges were'} rejected, so {rejected === 1 ? 'its' : 'their'} files stay as they were. The model calls in the panel say why.</p>
        {/if}
        {#if status.tooLarge?.length}
          <p>Too large to merge, left as they are: {status.tooLarge.join(', ')}.</p>
        {/if}
        {#if status.remainingGroups}
          <p>{status.remainingGroups} more {status.remainingGroups === 1 ? 'group' : 'groups'} of overlapping files left. Compact again to continue.</p>
        {/if}
      </div>
    {/if}

    <Dialog.Footer>
      <Button
        size="sm"
        variant="subtle"
        onclick={() => memoryStore.undoCompaction()}
        busy={memoryStore.undoing}
        disabled={memoryStore.compacting || !status.backupId}
      >
        {memoryStore.undoing ? 'Undoing...' : 'Undo'}
      </Button>
      <Button size="sm" bind:ref={keepButton} onclick={onkeep} disabled={memoryStore.undoing}>Keep changes</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
