<script lang="ts">
  /** What the last compaction changed, with its Undo. */
  import { memoryStore } from '../stores/memory.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import type { MemoryCompactionStatus } from '../../shared/types.js';
  import { Badge, type BadgeTone } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { keepFocus } from '../lib/return-focus.js';

  let { status, repo, onclose, back }: {
    status: MemoryCompactionStatus;
    repo: string;
    onclose: () => void;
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
            <span class="min-w-0 text-foreground break-words">{row.path}</span>
          </div>
          {#if row.reason}<p class="text-xs text-muted-foreground mt-0.5">{row.reason}</p>{/if}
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
      <Button size="sm" bind:ref={keepButton} onclick={onclose}>Keep changes</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
