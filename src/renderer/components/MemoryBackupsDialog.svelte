<script lang="ts">
  /** A project's memory backups: look inside one, or restore it. */
  import { onDestroy } from 'svelte';
  import { memoryStore } from '../stores/memory.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { moveFocus } from '../lib/return-focus.js';
  import { formatFileSize } from '$lib/file-attachments.js';

  let { repo, onclose }: {
    /** The project they are of, whatever the panel shows by now. */
    repo: string;
    onclose: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  void memoryStore.loadBackups(repo);

  let askingId = $state<string | null>(null);
  /** The Restore button the question came from, which gets the keyboard back. */
  let askedFrom: Element | null = null;
  /** Main refuses a restore during a run, whose steps would write over it. */
  const running = $derived(memoryStore.compacting && memoryStore.compactingRepo === repo);

  function dateOf(iso: string): string {
    const d = new Date(iso);
    return iso && !Number.isNaN(d.getTime()) ? d.toLocaleString() : 'unknown date';
  }

  /** Closed: a restore that ends now leaves a dialog opened since alone. */
  let gone = false;
  onDestroy(() => {
    gone = true;
    memoryStore.closeBackups();
  });

  async function restore(id: string) {
    const restored = await memoryStore.restoreBackup(repo, id);
    if (gone) return;
    if (restored) onclose();
    else closeQuestion();
  }

  function closeQuestion() {
    askingId = null;
    void moveFocus(() => askedFrom);
  }
</script>

<Dialog.Root open={true} onOpenChange={(o) => { if (!o) onclose(); }}>
  <Dialog.Content
    class="sm:max-w-lg max-h-[90vh] flex flex-col"
    onEscapeKeydown={(e: KeyboardEvent) => {
      // Goes back from the question. Once it's answered, Escape closes: the
      // restore carries on.
      if (!askingId || memoryStore.restoring) return;
      e.preventDefault();
      closeQuestion();
    }}
  >
    <Dialog.Header>
      <Dialog.Title>Memory backups</Dialog.Title>
      <Dialog.Description>
        Taken before each compaction or restore, for the repo, conventions and architecture notes. Thread notes aren't included.
      </Dialog.Description>
    </Dialog.Header>

    {#if memoryStore.backupsError}
      <Notice tone="danger">
        {#snippet actions()}
          <Button size="2xs" variant="link" onclick={() => memoryStore.loadBackups(repo)}>Try again</Button>
        {/snippet}
        <p>{memoryStore.backupsError}</p>
      </Notice>
    {/if}

    {#if memoryStore.backupsLoading}
      <p class="text-xs text-muted-foreground">Loading...</p>
    {:else if memoryStore.backups.length > 0}
      <div class="flex min-h-0 flex-1 flex-col gap-1 overflow-auto">
        {#each memoryStore.backups as backup (backup.id)}
          {@const date = dateOf(backup.createdAt)}
          {@const open = memoryStore.backupPreviewId === backup.id}
          <div class="shrink-0 bg-card border border-border">
            <div class="flex items-center justify-between gap-2 px-2 py-1.5">
              <div class="min-w-0">
                <div class="text-sm text-foreground">{date}</div>
                <div class="text-xs text-muted-foreground">{backup.fileCount} {backup.fileCount === 1 ? 'file' : 'files'}</div>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <Button
                  size="xs"
                  variant="quiet"
                  aria-expanded={open}
                  aria-label="{open ? 'Hide' : 'View'} the backup from {date}"
                  onclick={() => memoryStore.previewBackup(repo, backup.id)}
                >
                  {open ? 'Hide' : 'View'}
                </Button>
                <Button
                  size="xs"
                  variant="subtle"
                  busy={memoryStore.restoring}
                  disabled={running}
                  title={running ? 'Wait for the compaction to end' : undefined}
                  aria-label="Restore the backup from {date}"
                  onclick={(e: MouseEvent) => { askedFrom = e.currentTarget as Element; askingId = backup.id; }}
                >
                  Restore
                </Button>
              </div>
            </div>
            {#if askingId === backup.id}
              <Confirm
                class="border-t border-border px-2 py-1.5"
                message="Replace the current repo, conventions and architecture notes with this backup? They are backed up first, so you can go back."
                confirm="Restore"
                busy={memoryStore.restoring}
                disabled={running}
                onconfirm={() => restore(backup.id)}
                oncancel={closeQuestion}
              />
            {/if}
            {#if open}
              <div class="border-t border-border px-2 py-1.5">
                {#each memoryStore.backupPreviewFiles as file (file.path)}
                  <button
                    onclick={() => memoryStore.readBackupFile(repo, backup.id, file.path)}
                    aria-current={memoryStore.backupPreviewFile?.path === file.path}
                    class="w-full flex items-center justify-between text-xs px-1 py-0.5 transition-colors
                      {memoryStore.backupPreviewFile?.path === file.path ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}"
                  >
                    <span class="min-w-0 break-words text-left">{file.path}</span>
                    <span class="shrink-0 ml-2">{formatFileSize(file.bytes)}</span>
                  </button>
                {/each}
                {#if memoryStore.backupPreviewFile}
                  <pre class="mt-1 max-h-40 overflow-auto text-xs text-foreground/80 whitespace-pre-wrap p-1.5 bg-background border border-border">{memoryStore.backupPreviewFile.content}</pre>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {:else if !memoryStore.backupsError}
      <p class="text-xs text-muted-foreground">No backups yet. One is made before each compaction.</p>
    {/if}

    <Dialog.Footer>
      <Button size="sm" variant="secondary" onclick={onclose}>Close</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
