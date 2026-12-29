<script lang="ts">
  import { timeAgo } from '../lib/time-ago.js';
  import { tick, untrack } from 'svelte';
  import { memoryStore } from '../stores/memory.svelte.js';
  import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { matchesKey } from '../lib/keyboard-shortcuts.js';
  import { focusWhenDone, keepFocus, moveFocus } from '../lib/return-focus.js';
  import { effectiveCompactTimeoutSeconds } from '../../shared/compact-timeout.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import HistoryIcon from '@lucide/svelte/icons/history';
  import Minimize2Icon from '@lucide/svelte/icons/minimize-2';
  import MemoryCompactDialog from './MemoryCompactDialog.svelte';
  import MemoryCompactSteps from './MemoryCompactSteps.svelte';
  import MemoryPromptView from './MemoryPromptView.svelte';
  import { stepTiming } from '$lib/compaction-steps.js';
  import type { MemoryCompactionStep } from '../../shared/types.js';

  interface Props {
    open: boolean;
    onclose: () => void;
  }

  let { open, onclose }: Props = $props();

  /** The file being edited: `before` is the content the edit started from.
   *  Kept apart from the file shown, which a finished compaction clears. */
  let edit = $state<{ path: string; before: string; text: string } | null>(null);
  const unsaved = $derived(edit !== null && edit.text !== edit.before);
  /** A question about the edit: discard it and then do `then`, or save it over
   *  a file that changed meanwhile. */
  let asking = $state<{ kind: 'discard'; then: () => void; back?: () => Element | null | undefined } | { kind: 'overwrite' } | null>(null);
  let editBox = $state<HTMLTextAreaElement | null>(null);
  // Where the keyboard goes when the control it was on gives way to another
  let editButton = $state<HTMLElement | null>(null);
  let deleteButton = $state<HTMLElement | null>(null);
  let newFileButton = $state<HTMLElement | null>(null);
  let compactButton = $state<HTMLElement | null>(null);
  let keepButton = $state<HTMLElement | null>(null);
  let pruneButton = $state<HTMLElement | null>(null);
  let backupsButton = $state<HTMLElement | null>(null);
  let fileList = $state<HTMLElement | null>(null);
  const shownPath = $derived(edit?.path ?? memoryStore.selectedFile?.path ?? null);
  let showNewFile = $state(false);
  let newFilePath = $state('');
  let newFileError = $state('');
  /** The New file dialog closed because it made the file. */
  let createdFile = false;

  /** Focus the new-file input once the dialog has finished mounting (after
   *  the dialog's own open-autofocus has run). */
  function focusOnMount(node: HTMLElement) {
    void tick().then(() => node.focus());
  }
  let newFileFolder = $state('repo');
  let confirmDeletePath = $state<string | null>(null);
  /** The Archived folder is closed until asked for: it can hold many notes. */
  let archivedOpen = $state(false);
  let confirmDeleteArchivedPath = $state<string | null>(null);
  let showBackups = $state(false);
  let confirmRestoreId = $state<string | null>(null);
  let showPrune = $state(false);
  let pruneDays = $state('30');
  let pruneSelection = $state<Record<string, boolean>>({});
  let confirmPrune = $state(false);

  const pruneDayPresets = [7, 30, 90, 180];

  const compactStageLabels: Record<string, string> = {
    pruning: 'Archiving expired thread notes',
    planning: 'Planning: reading every file\'s title and opening',
  };
  let compactStageLabel = $derived(
    memoryStore.compactStage === 'merging' && memoryStore.compactProgress
      ? `Merging: ${memoryStore.compactProgress.done} of ${memoryStore.compactProgress.total} ${memoryStore.compactProgress.total === 1 ? 'group' : 'groups'} done`
      : compactStageLabels[memoryStore.compactStage ?? ''] ?? `Compacting ${memoryStore.stats?.fileCount ?? ''} memory files`
  );
  /** The steps of the running or last run, when they are this project's. */
  let compactSteps = $derived(
    memoryStore.compactStepsRepo === memoryStore.activeRepo ? memoryStore.compactSteps : []
  );
  /** The step whose prompt is shown, by index. */
  let viewingStepIndex = $state<number | null>(null);
  let viewingStep = $derived(compactSteps.find((s) => s.index === viewingStepIndex) ?? null);
  function viewStep(step: MemoryCompactionStep) {
    viewingStepIndex = step.index;
  }
  let compactTimeoutSeconds = $derived(effectiveCompactTimeoutSeconds(settingsStore.current.memoryCompactTimeoutSeconds));

  function formatElapsed(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  const folders = ['repo', 'conventions', 'architecture', 'sessions'];

  // The project the panel shows by default: the one picked in the sidebar's
  // tiles, else the open conversation's, else
  // the first. A string, so the effect below only re-runs when it changes:
  // reading the conversation list directly re-ran it on every status change
  // or rename anywhere, reloading the panel and closing an edit in progress.
  const defaultRepo = $derived.by(() => {
    const currentRepo = pickedProjectStore.path ?? store.activeSession?.repoPath;
    return currentRepo && store.repos.includes(currentRepo) ? currentRepo : (store.repos[0] ?? null);
  });

  $effect(() => {
    if (!open || !defaultRepo) return;
    const repo = defaultRepo;
    untrack(() => {
      if (unsaved) return;
      edit = null;
      void memoryStore.loadForRepo(repo);
    });
  });

  const fileRows = () => [...(fileList?.querySelectorAll<HTMLElement>('[data-memory-row]') ?? [])];
  const fileRow = (path: string | null | undefined) => fileRows().find((row) => row.dataset.memoryRow === path);

  /** The rows around `path`, nearest first: the ones after it, then before. */
  function rowsAround(path: string): string[] {
    const paths = fileRows().map((row) => row.dataset.memoryRow ?? '');
    const at = paths.indexOf(path);
    return at < 0 ? [] : [...paths.slice(at + 1), ...paths.slice(0, at).reverse()];
  }

  /** As a delete question closes: back to Delete if it is still there, else
   *  to the file now in the deleted one's place. */
  function afterDeleteQuestion(e: Event) {
    e.preventDefault();
    void moveFocus(() => deleteButton, () => fileRow(deletedNext.find(fileRow)), () => newFileButton);
  }
  /** The rows that could take the deleted file's place, nearest first. */
  let deletedNext: string[] = [];

  /** Leave the edit, asking first if it has unsaved changes, then do `then`.
   *  `back` is where the keyboard goes once the question was answered. */
  function leaveEdit(then: () => void, back?: () => Element | null | undefined) {
    if (unsaved) {
      asking = { kind: 'discard', then, back };
      return;
    }
    edit = null;
    asking = null;
    then();
  }

  function discardEdit(then: () => void, back?: () => Element | null | undefined) {
    edit = null;
    asking = null;
    then();
    if (back) void moveFocus(back);
  }

  function keepEditing() {
    asking = null;
    void moveFocus(() => editBox);
  }

  function requestClose() {
    leaveEdit(onclose);
  }

  function selectFile(path: string) {
    if (path === edit?.path) return;
    leaveEdit(() => void memoryStore.readFile(path), () => fileRow(path));
  }

  function selectArchived(path: string) {
    leaveEdit(() => void memoryStore.readArchivedNote(path), () => fileRow(path));
  }

  /** The archived note shown, when the file shown is one. */
  const selectedArchivedNote = $derived(memoryStore.selectedFile?.archived
    ? memoryStore.archived.find((n) => n.relativePath === memoryStore.selectedFile?.path) ?? null
    : null);

  /** A file tree row's colours: highlighted when it's the file shown. */
  function treeRow(path: string): string {
    return shownPath === path ? 'bg-sidebar-accent text-foreground' : 'hover:bg-sidebar-accent/50';
  }

  async function confirmDeleteArchived() {
    if (confirmDeleteArchivedPath) {
      deletedNext = rowsAround(confirmDeleteArchivedPath);
      await memoryStore.deleteArchivedNote(confirmDeleteArchivedPath);
      confirmDeleteArchivedPath = null;
    }
  }

  function formatDay(iso: string): string {
    const d = new Date(iso);
    return iso && !Number.isNaN(d.getTime()) ? d.toLocaleDateString() : 'unknown date';
  }

  function startEdit() {
    if (memoryStore.selectedFile && !memoryStore.selectedFile.archived) {
      const { path, content } = memoryStore.selectedFile;
      edit = { path, before: content, text: content };
      // At the top, where reading starts, not after the text just filled in
      void moveFocus(() => editBox).then(() => editBox?.setSelectionRange(0, 0));
    }
  }

  /** Save the edit. If the file isn't as it was when the edit started (an
   *  auto-save or a compaction changed it), ask before writing over it. */
  async function saveEdit(over = false) {
    const current = edit;
    if (!current || memoryStore.saving) return;
    asking = null;
    const focus = focusWhenDone();
    const result = await memoryStore.writeFile(current.path, current.text, over ? undefined : current.before);
    if (edit !== current) return;
    if (result === 'saved') {
      edit = null;
      asking = null;
      void focus(() => editButton);
    } else if (result === 'refused') {
      asking = { kind: 'overwrite' };
    }
  }

  function cancelEdit() {
    const path = edit?.path;
    // Shows the file as it is now, if a compaction hasn't removed it.
    leaveEdit(() => {
      if (path && memoryStore.files.some((f) => f.relativePath === path)) void memoryStore.readFile(path);
      else memoryStore.selectedFile = null;
      void moveFocus(() => editButton, () => fileRow(path), () => newFileButton);
    });
  }

  /** Ctrl+S saves the edit from anywhere in the panel, as in the skill editor. */
  function saveOnCtrlS(e: KeyboardEvent) {
    if (!edit || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || !matchesKey(e, 's')) return;
    e.preventDefault();
    if (!asking) void saveEdit();
  }

  function openNewFile() {
    leaveEdit(() => {
      newFilePath = '';
      newFileFolder = 'repo';
      newFileError = '';
      createdFile = false;
      showNewFile = true;
    });
  }

  async function createNewFile() {
    const name = newFilePath.trim().replace(/\.md$/, '');
    if (!name || memoryStore.saving) return;
    newFileError = '';
    const fullPath = `${newFileFolder}/${name}.md`;
    const now = new Date().toISOString();
    const content = `---\ntitle: "${name}"\nupdatedAt: "${now}"\n---\n\n`;
    const result = await memoryStore.writeFile(fullPath, content, null);
    if (result === 'saved') {
      createdFile = true;
      showNewFile = false;
    }
    else if (result === 'refused') newFileError = `${fullPath} already exists. Choose another name.`;
    else newFileError = memoryStore.error ?? `Couldn't create ${fullPath}.`;
  }

  async function confirmDelete() {
    if (confirmDeletePath) {
      deletedNext = rowsAround(confirmDeletePath);
      await memoryStore.deleteFile(confirmDeletePath);
      confirmDeletePath = null;
    }
  }

  function switchRepo(repoPath: string) {
    leaveEdit(() => void memoryStore.loadForRepo(repoPath), () => document.getElementById('memory-project'));
  }

  function openBackups() {
    void memoryStore.loadBackups();
    showBackups = true;
  }

  async function confirmRestore() {
    if (confirmRestoreId) {
      await memoryStore.restoreBackup(confirmRestoreId);
      confirmRestoreId = null;
      showBackups = false;
    }
  }

  function formatBackupDate(iso: string): string {
    if (!iso) return 'unknown';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? 'unknown' : d.toLocaleString();
  }

  const pruneDaysNum = $derived(Math.max(0, Math.floor(Number(pruneDays)) || 0));
  /** The preset matching the typed days, if any, for the preset buttons. */
  const prunePreset = $derived(pruneDayPresets.includes(pruneDaysNum) ? String(pruneDaysNum) : '');
  const prunableNotes = $derived(memoryStore.sessionNotesOlderThan(pruneDaysNum));
  const pruneSelectedPaths = $derived(prunableNotes.map(n => n.relativePath).filter(p => pruneSelection[p]));

  // ─── Budget meter ───
  const budgetPct = $derived(memoryStore.stats
    ? Math.min(100, Math.round((memoryStore.stats.promptBytes / memoryStore.stats.budgetBytes) * 100))
    : 0);
  const budgetWarn = $derived(budgetPct >= 75);

  function formatKb(bytes: number): string {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  // Re-select all matches whenever the dialog opens or the cutoff changes
  $effect(() => {
    if (showPrune) {
      const sel: Record<string, boolean> = {};
      for (const note of prunableNotes) sel[note.relativePath] = true;
      pruneSelection = sel;
    }
  });

  async function deletePruned() {
    const paths = pruneSelectedPaths;
    confirmPrune = false;
    showPrune = false;
    await memoryStore.deleteFiles(paths);
  }
</script>

<!-- Bound through functions, so a close it holds back for unsaved changes
     leaves the panel open. -->
<Dialog.Root bind:open={() => open, (o) => { if (!o) requestClose(); }}>
  <Dialog.Content
    class="sm:max-w-4xl max-h-[90vh] flex flex-col"
    onEscapeKeydown={(e: KeyboardEvent) => {
      // A second Escape answers the question with Cancel.
      if (!asking) return;
      e.preventDefault();
      keepEditing();
    }}
    onkeydown={saveOnCtrlS}
  >
    <Dialog.Header>
      <Dialog.Title>Project Memory</Dialog.Title>
      <Dialog.Description>
        Persistent notes about your project that the agent can read and write.
      </Dialog.Description>
    </Dialog.Header>

    <!-- Repo selector -->
    {#if store.repos.length > 1}
      <div class="mb-2">
        <Label for="memory-project" class="mb-1 block">Project</Label>
        <Select.Root type="single" bind:value={() => memoryStore.activeRepo ?? '', (v) => { if (v) switchRepo(v); }}>
          <Select.Trigger id="memory-project" class="w-full">
            {memoryStore.activeRepo?.split(/[/\\]/).pop() ?? 'Select project'}
          </Select.Trigger>
          <Select.Content>
            {#each store.repos as repo, i (i)}
              <Select.Item value={repo} label={repo.split(/[/\\]/).pop() ?? repo} />
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
    {/if}

    <!-- Budget meter: how much of the agent's system-prompt budget memory uses
         (conventions in full plus one index line per file) -->
    {#if memoryStore.stats}
      <div class="mb-2">
        <div class="flex items-center justify-between text-xs mb-1">
          <span
            class="text-muted-foreground"
            title={`The agent gets conventions/ in full and an index of every other file, which it reads when needed.${memoryStore.stats.fullFiles.length > 0 ? ` Loaded in full: ${memoryStore.stats.fullFiles.join(', ')}` : ''}`}
          >
            Agent prompt budget:
            <span class={budgetWarn ? 'text-amber-500 font-medium' : 'text-foreground/80'}>
              {formatKb(memoryStore.stats.promptBytes)} / {formatKb(memoryStore.stats.budgetBytes)}
            </span>
            {#if memoryStore.stats.unlistedFiles.length > 0}
              <span
                class="text-amber-500 font-medium"
                title={`Not in the agent's index, though it can still find them with memory_search or memory_list: ${memoryStore.stats.unlistedFiles.join(', ')}`}
              >
                · {memoryStore.stats.unlistedFiles.length} {memoryStore.stats.unlistedFiles.length === 1 ? 'file' : 'files'} left out of the index
              </span>
            {/if}
          </span>
          {#if memoryStore.stats.lastCompactedAt}
            <span class="text-muted-foreground">
              Last compacted {timeAgo(memoryStore.stats.lastCompactedAt)}
            </span>
          {/if}
        </div>
        <div class="h-1.5 w-full bg-border overflow-hidden">
          <div
            class="h-full transition-all {budgetPct >= 100 ? 'bg-destructive' : budgetWarn ? 'bg-amber-500' : 'bg-primary'}"
            style="width: {budgetPct}%"
          ></div>
        </div>
      </div>
    {/if}

    <div class="flex gap-3 flex-1 min-h-0 overflow-hidden">
      <!-- File tree sidebar -->
      <div bind:this={fileList} class="w-48 shrink-0 overflow-auto border-r border-border pr-3">
        <div class="flex items-center justify-between mb-2">
          <SectionLabel>Files</SectionLabel>
          <Button
            bind:ref={newFileButton}
            size="icon-2xs"
            variant="quiet"
            onclick={openNewFile}
            title="New memory file"
            aria-label="New memory file"
          >
            <PlusIcon />
          </Button>
        </div>

        {#if memoryStore.loading && memoryStore.files.length === 0 && memoryStore.archived.length === 0}
          <p class="text-xs text-muted-foreground">Loading...</p>
        {:else if memoryStore.files.length === 0 && memoryStore.archived.length === 0}
          <p class="text-xs text-muted-foreground">No memory files yet. Click + to create one.</p>
        {:else}
          {#each memoryStore.folders as folder (folder)}
            <div class="mb-2">
              <span class="text-xs font-medium text-muted-foreground">{folder}/</span>
              {#each memoryStore.filesByFolder[folder] as file (file.relativePath)}
                <Button
                  size="xs"
                  variant="quiet"
                  data-memory-row={file.relativePath}
                  onclick={() => selectFile(file.relativePath)}
                  class="w-full justify-start {treeRow(file.relativePath)}"
                  title={file.description ? `${file.relativePath}\n${file.description}` : file.relativePath}
                >
                  <span class="truncate">{file.title || file.relativePath.split('/').pop()?.replace('.md', '')}</span>
                </Button>
              {/each}
            </div>
          {/each}
          {#if memoryStore.archived.length > 0}
            <details class="mb-2" bind:open={archivedOpen}>
              <summary
                class="text-xs font-medium text-muted-foreground cursor-pointer select-none hover:text-foreground"
                title="Old thread notes, archived when they expired. Agents find them with memory_search, so delete any that are wrong."
              >
                archived/ ({memoryStore.archived.length})
              </summary>
              {#if archivedOpen}
                {#each memoryStore.archived as note (note.relativePath)}
                  <Button
                    size="xs"
                    variant="quiet"
                    data-memory-row={note.relativePath}
                    onclick={() => selectArchived(note.relativePath)}
                    class="w-full justify-start {treeRow(note.relativePath)}"
                    title={`Was ${note.originalPath}, archived ${formatDay(note.archivedAt)}${note.description ? `\n${note.description}` : ''}`}
                  >
                    <span class="truncate">{note.title}</span>
                  </Button>
                {/each}
              {/if}
            </details>
          {/if}
        {/if}
      </div>

      <!-- File content area -->
      <div class="flex-1 min-w-0 flex flex-col overflow-hidden">
        {#if edit}
          <div class="flex items-center justify-between mb-2">
            <span class="text-xs text-muted-foreground truncate" title={edit.path}>{edit.path}</span>
            <div class="flex items-center gap-1 shrink-0">
              <Button size="sm" variant="quiet" onclick={cancelEdit} disabled={!!asking}>Cancel</Button>
              <Button size="sm" onclick={() => saveEdit()} busy={memoryStore.saving} disabled={!!asking}>
                {memoryStore.saving ? 'Saving...' : 'Save'}
              </Button>
            </div>
          </div>
          {#if asking}
            {@const question = asking}
            <Confirm
              class="mb-2"
              message={question.kind === 'discard'
                ? `Discard your changes to ${edit.path}?`
                : `${edit.path} was changed or removed while you were editing it. Save your version over it?`}
              confirm={question.kind === 'discard' ? 'Discard' : 'Save over it'}
              onconfirm={() => { if (question.kind === 'discard') discardEdit(question.then, question.back); else void saveEdit(true); }}
              oncancel={keepEditing}
            />
          {/if}
          <textarea
            bind:this={editBox}
            bind:value={edit.text}
            readonly={memoryStore.saving}
            aria-label={`Edit ${edit.path}`}
            class="flex-1 w-full text-sm bg-card border border-border p-2 text-foreground font-mono resize-none focus:outline-none focus:border-primary"
            spellcheck="false"
          ></textarea>
        {:else if memoryStore.selectedFile}
          <div class="flex items-center justify-between mb-2">
            <span class="text-xs text-muted-foreground truncate" title={memoryStore.selectedFile.path}>
              {memoryStore.selectedFile.path}
            </span>
            <div class="flex items-center gap-1 shrink-0">
              {#if memoryStore.selectedFile.archived}
                <Button bind:ref={deleteButton} size="sm" variant="outline-destructive" onclick={() => confirmDeleteArchivedPath = memoryStore.selectedFile!.path}>
                  Delete
                </Button>
              {:else}
                <Button bind:ref={editButton} size="sm" variant="quiet" onclick={startEdit}>Edit</Button>
                <Button bind:ref={deleteButton} size="sm" variant="outline-destructive" onclick={() => confirmDeletePath = memoryStore.selectedFile!.path}>
                  Delete
                </Button>
              {/if}
            </div>
          </div>

          {#if memoryStore.selectedFile.archived}
            <p class="text-xs text-muted-foreground mb-2">
              Archived thread note{selectedArchivedNote ? `: was ${selectedArchivedNote.originalPath}, archived ${formatDay(selectedArchivedNote.archivedAt)}` : ''}.
              Read-only. Agents can find it with memory_search and may take it as current, so delete it if it's wrong.
            </p>
          {/if}

          <pre class="flex-1 overflow-auto text-sm text-foreground/80 whitespace-pre-wrap p-2 bg-card border border-border">{memoryStore.selectedFile.content}</pre>
        {:else}
          <div class="flex-1 flex items-center justify-center">
            <p class="text-sm text-muted-foreground">Select a memory file to view or edit</p>
          </div>
        {/if}
      </div>
    </div>

    {#if memoryStore.error}
      <p class="text-xs text-destructive mt-2">{memoryStore.error}</p>
    {:else if memoryStore.compacting}
      <div class="mt-2 flex items-center gap-3">
        <Pulse size="xs" />
        <p class="text-xs text-muted-foreground flex-1">
          {compactStageLabel} · {formatElapsed(memoryStore.compactElapsedSeconds)} elapsed
          <span class="text-muted-foreground">(each step times out after {formatElapsed(compactTimeoutSeconds)})</span>
        </p>
        <Button
          size="2xs"
          variant="outline-destructive"
          onclick={() => { void memoryStore.cancelCompact(); void moveFocus(() => compactButton); }}
          title="Stop now. Steps already finished stay applied, and Undo reverts them."
        >
          Cancel
        </Button>
      </div>
      <p class="text-xs text-muted-foreground mt-1 ml-4.5">
        You can close this panel: compaction continues in the background, and a notification offers the summary when it finishes.
      </p>
    {:else if memoryStore.compactionIsHere && !memoryStore.compactionReviewOpen}
      <!-- It finished while something was being typed, or with the panel closed -->
      <p class="text-xs text-muted-foreground mt-2" role="status">
        {memoryStore.compactionSummary}
        <Button variant="link" size="inline" class="text-xs" onclick={() => memoryStore.reviewCompaction()}>Review</Button>
      </p>
    {:else if memoryStore.compactMessage}
      <p class="text-xs text-muted-foreground mt-2">{memoryStore.compactMessage}</p>
    {/if}

    {#if compactSteps.length > 0}
      {#if memoryStore.compacting}
        <div class="mt-2">
          <MemoryCompactSteps steps={compactSteps} now={memoryStore.compactNow} onview={viewStep} />
        </div>
      {:else}
        <details class="mt-2 text-xs">
          <summary class="cursor-pointer text-muted-foreground hover:text-foreground select-none">
            Last run's model calls ({compactSteps.length})
          </summary>
          <div class="mt-1">
            <MemoryCompactSteps steps={compactSteps} now={memoryStore.compactNow} onview={viewStep} />
          </div>
        </details>
      {/if}
    {/if}

    <Dialog.Footer class="sm:justify-between">
      <div class="flex items-center gap-1">
        <Button
          bind:ref={compactButton}
          size="icon-sm"
          variant="secondary"
          onclick={() => memoryStore.openCompactPreview()}
          busy={memoryStore.compacting || memoryStore.compactPreviewLoading}
          disabled={memoryStore.files.length === 0}
          title="Compact: merge overlapping notes, resolve contradictions, and describe files that have no description. Shows the agent, model and prompt before it starts. Each run merges up to 6 groups; press again to continue. Shows a summary you can undo."
          aria-label={memoryStore.compacting ? 'Compacting…' : 'Compact'}
        >
          <Minimize2Icon />
        </Button>
        <Button bind:ref={backupsButton} size="icon-sm" variant="quiet" onclick={openBackups} title="Backups: view and restore snapshots taken before each compaction" aria-label="Backups">
          <HistoryIcon />
        </Button>
        <!-- The same broom as the sidebar's "Clean up old threads" -->
        <Button bind:ref={pruneButton} size="icon-sm" variant="quiet" onclick={() => showPrune = true} title="Clean up notes: review and delete old thread notes (memory files only, never your actual threads)" aria-label="Clean up notes">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m13 11 9-9"/><path d="M14.6 12.6c.8.8.9 2.1.2 3L10 22l-8-8 6.4-4.8c.9-.7 2.2-.6 3 .2Z"/><path d="m6.8 10.4 6.8 6.8"/><path d="m5 17 1.4-1.4"/></svg>
        </Button>
      </div>
      <Button size="sm" variant="secondary" onclick={requestClose}>Close</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- New file dialog -->
{#if showNewFile}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) showNewFile = false; }}>
    <Dialog.Content
      class="max-w-xs"
      onCloseAutoFocus={(e: Event) => {
        // Back to New, or on to the file it made. (The control that had the
        // keyboard may be the question about unsaved changes, now gone.)
        e.preventDefault();
        void moveFocus(() => (createdFile ? editButton : null), () => newFileButton);
      }}
    >
      <Dialog.Header>
        <Dialog.Title>New Memory File</Dialog.Title>
      </Dialog.Header>
      <div class="flex flex-col gap-3">
        <div>
          <Label for="memory-new-folder" class="mb-1 block">Folder</Label>
          <Select.Root type="single" value={newFileFolder} onValueChange={(v) => { if (v) newFileFolder = v; }}>
            <Select.Trigger id="memory-new-folder" class="w-full">
              {newFileFolder}/
            </Select.Trigger>
            <Select.Content>
              {#each folders as f (f)}
                <Select.Item value={f} label="{f}/" />
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
        <div>
          <label for="memory-new-file-name" class="text-xs text-muted-foreground block mb-1">File name</label>
          <input
            id="memory-new-file-name"
            type="text"
            bind:value={newFilePath}
            placeholder="e.g. release-steps"
            aria-invalid={!!newFileError}
            aria-describedby="memory-new-file-note"
            class="w-full text-sm bg-card border border-border px-2 py-1.5 text-foreground focus:outline-none focus:border-primary"
            onkeydown={(e) => { if (e.key === 'Enter') void createNewFile(); }}
            use:focusOnMount
          />
          {#if newFileError}
            <span id="memory-new-file-note" class="text-xs text-destructive mt-1" role="alert">{newFileError}</span>
          {:else}
            <span id="memory-new-file-note" class="text-xs text-muted-foreground mt-1">.md will be added automatically</span>
          {/if}
        </div>
      </div>
      <Dialog.Footer>
        <Button variant="subtle" onclick={() => showNewFile = false}>Cancel</Button>
        <Button onclick={createNewFile} busy={memoryStore.saving} disabled={!newFilePath.trim()}>Create</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Before a run: agent, model for this run, planning prompt -->
{#if open && memoryStore.compactPreview}
  <MemoryCompactDialog
    preview={memoryStore.compactPreview}
    changed={memoryStore.compactPreviewChanged}
    onstart={(model: string | undefined) => memoryStore.compact(model)}
    oncancel={() => memoryStore.closeCompactPreview()}
  />
{/if}

<!-- One compaction step's prompt -->
{#if viewingStep}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) viewingStepIndex = null; }}>
    <Dialog.Content class="sm:max-w-2xl">
      <Dialog.Header>
        <Dialog.Title>{viewingStep.label}</Dialog.Title>
        <Dialog.Description>
          {viewingStep.state} · model {viewingStep.model ?? "the agent's default"} · {stepTiming(viewingStep, memoryStore.compactNow)}{viewingStep.detail ? ` · ${viewingStep.detail}` : ''}
        </Dialog.Description>
      </Dialog.Header>
      <MemoryPromptView systemPrompt={viewingStep.systemPrompt} userMessage={viewingStep.userMessage} maxHeight="max-h-[55vh]" />
      <Dialog.Footer>
        <Button onclick={() => viewingStepIndex = null}>Close</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Compaction result: what changed, with one-click Undo -->
{#if memoryStore.lastCompaction && memoryStore.compactionReviewOpen}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) memoryStore.dismissCompaction(); }}>
    <!-- Starts on Keep changes, not on Undo, so a stray key changes nothing.
         What had the keyboard before (the run's Cancel, Review) may be gone. -->
    <Dialog.Content
      class="max-w-md"
      onOpenAutoFocus={(e: Event) => { e.preventDefault(); keepButton?.focus(); }}
      onCloseAutoFocus={() => void keepFocus(() => compactButton)}
    >
      <Dialog.Header>
        <Dialog.Title>Memory Compacted</Dialog.Title>
        <Dialog.Description>
          {memoryStore.compactionProject ? `${memoryStore.compactionProject}: ` : ''}{memoryStore.lastCompaction.filesChanged.length} {memoryStore.lastCompaction.filesChanged.length === 1 ? 'file' : 'files'} changed{#if memoryStore.lastCompaction.descriptionsAdded}, including {memoryStore.lastCompaction.descriptionsAdded} {memoryStore.lastCompaction.descriptionsAdded === 1 ? 'file' : 'files'} given a description{/if}. A snapshot of the previous state was saved: Undo restores it.
        </Dialog.Description>
      </Dialog.Header>

      {#if memoryStore.lastCompaction.error || memoryStore.lastCompaction.skippedReason === 'cancelled'}
        <p class="text-xs text-destructive">Stopped early: {memoryStore.lastCompaction.error ?? 'cancelled'}.</p>
      {/if}
      {#if memoryStore.lastCompaction.remainingGroups}
        <p class="text-xs text-muted-foreground">
          {memoryStore.lastCompaction.remainingGroups} more {memoryStore.lastCompaction.remainingGroups === 1 ? 'group' : 'groups'} of overlapping files left. Press Compact again to continue.
        </p>
      {/if}

      {#if memoryStore.lastCompaction.changes?.length}
        <div class="flex flex-col gap-1 max-h-64 overflow-auto">
          {#each memoryStore.lastCompaction.changes as change, i (`${i}:${change.path}`)}
            <div class="px-2 py-1.5 bg-card border border-border">
              <div class="flex items-center gap-2 text-sm">
                <Badge tone={change.action === 'delete' ? 'danger' : 'primary'} class="uppercase tracking-wide">
                  {change.action === 'delete' ? 'removed' : 'rewritten'}
                </Badge>
                <span class="text-foreground truncate" title={change.path}>{change.path}</span>
              </div>
              {#if change.reason}
                <p class="text-xs text-muted-foreground mt-0.5">{change.reason}</p>
              {/if}
            </div>
          {/each}
        </div>
      {/if}

      <Dialog.Footer>
        <Button
          variant="secondary"
          onclick={() => memoryStore.undoCompaction()}
          busy={memoryStore.undoing}
          disabled={!memoryStore.lastCompaction.backupId}
        >
          {memoryStore.undoing ? 'Undoing…' : 'Undo'}
        </Button>
        <Button bind:ref={keepButton} onclick={() => memoryStore.dismissCompaction()}>Keep changes</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Backups dialog -->
{#if showBackups}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) showBackups = false; }}>
    <!-- A restore closes this with the question over it, which had the keyboard -->
    <Dialog.Content class="max-w-md" onCloseAutoFocus={() => void moveFocus(() => backupsButton)}>
      <Dialog.Header>
        <Dialog.Title>Memory Backups</Dialog.Title>
        <Dialog.Description>
          Snapshots taken before each compaction or restore. Restoring replaces the current repo, conventions and architecture notes (a snapshot of the current state is taken first).
        </Dialog.Description>
      </Dialog.Header>
      {#if memoryStore.backups.length === 0}
        <p class="text-sm text-muted-foreground py-2">No backups yet. One is created automatically before each compaction.</p>
      {:else}
        <div class="flex flex-col gap-1 max-h-72 overflow-auto">
          {#each memoryStore.backups as backup (backup.id)}
            <div class="bg-card border border-border">
              <div class="flex items-center justify-between gap-2 px-2 py-1.5">
                <div class="min-w-0">
                  <div class="text-sm text-foreground truncate">{formatBackupDate(backup.createdAt)}</div>
                  <div class="text-xs text-muted-foreground">{backup.fileCount} {backup.fileCount === 1 ? 'file' : 'files'}</div>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <Button size="sm" variant="quiet" onclick={() => memoryStore.previewBackup(backup.id)}>
                    {memoryStore.backupPreviewId === backup.id ? 'Hide' : 'View'}
                  </Button>
                  <Button size="sm" variant="quiet" onclick={() => confirmRestoreId = backup.id}>
                    Restore
                  </Button>
                </div>
              </div>
              {#if memoryStore.backupPreviewId === backup.id}
                <div class="border-t border-border px-2 py-1.5">
                  {#each memoryStore.backupPreviewFiles as file (file.path)}
                    <button
                      onclick={() => memoryStore.readBackupFile(backup.id, file.path)}
                      class="w-full flex items-center justify-between text-xs px-1 py-0.5 transition-colors
                        {memoryStore.backupPreviewFile?.path === file.path ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}"
                    >
                      <span class="truncate">{file.path}</span>
                      <span class="shrink-0 ml-2 text-muted-foreground">{(file.bytes / 1024).toFixed(1)} KB</span>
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
      {/if}
      <Dialog.Footer>
        <Button variant="secondary" onclick={() => showBackups = false}>Close</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Prune sessions dialog -->
{#if showPrune}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) showPrune = false; }}>
    <Dialog.Content class="max-w-md" onCloseAutoFocus={() => void moveFocus(() => pruneButton)}>
      <Dialog.Header>
        <Dialog.Title>Clean Up Thread Notes</Dialog.Title>
        <Dialog.Description>
          Delete old thread notes: the agent's memory files about past work. Your actual threads in the sidebar are never touched. Deletion is permanent; thread notes are not included in compaction backups.
        </Dialog.Description>
      </Dialog.Header>

      <div class="flex items-center gap-2">
        <Label class="shrink-0">Older than</Label>
        <input
          type="number"
          min="0"
          bind:value={pruneDays}
          class="w-16 text-sm bg-card border border-border px-2 py-1 text-foreground focus:outline-none focus:border-primary"
        />
        <span class="text-xs text-muted-foreground">days</span>
        <Segmented.Root
          value={prunePreset}
          onValueChange={(v) => { if (v) pruneDays = v; }}
          aria-label="Older than (days)"
          class="ml-1"
        >
          {#each pruneDayPresets as d (d)}
            <Segmented.Item value={String(d)}>{d}</Segmented.Item>
          {/each}
        </Segmented.Root>
      </div>

      {#if prunableNotes.length === 0}
        <p class="text-sm text-muted-foreground py-2">No thread notes older than {pruneDays} days.</p>
      {:else}
        <div class="flex flex-col gap-1 max-h-64 overflow-auto">
          {#each prunableNotes as note (note.relativePath)}
            <label class="flex items-center gap-2 px-2 py-1.5 bg-card border border-border cursor-pointer">
              <input
                type="checkbox"
                checked={pruneSelection[note.relativePath] ?? false}
                onchange={(e) => pruneSelection[note.relativePath] = e.currentTarget.checked}
              />
              <div class="min-w-0 flex-1">
                <div class="text-sm text-foreground truncate" title={note.relativePath}>
                  {note.title || note.relativePath.split('/').pop()?.replace('.md', '')}
                </div>
                <div class="text-xs text-muted-foreground">
                  {note.ts > 0 ? formatBackupDate(note.updatedAt) : 'unknown date'}
                </div>
              </div>
            </label>
          {/each}
        </div>
      {/if}

      <Dialog.Footer>
        <Button variant="subtle" onclick={() => showPrune = false}>Cancel</Button>
        <Button
          variant="destructive"
          disabled={pruneSelectedPaths.length === 0}
          onclick={() => confirmPrune = true}
        >
          Delete {pruneSelectedPaths.length} {pruneSelectedPaths.length === 1 ? 'note' : 'notes'}
        </Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Prune confirmation -->
{#if confirmPrune}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) confirmPrune = false; }}>
    <Dialog.Content class="max-w-xs">
      <Dialog.Header>
        <Dialog.Title>Delete Thread Notes?</Dialog.Title>
        <Dialog.Description>
          Permanently delete {pruneSelectedPaths.length} thread {pruneSelectedPaths.length === 1 ? 'note' : 'notes'}? This cannot be undone.
        </Dialog.Description>
      </Dialog.Header>
      <Dialog.Footer>
        <Button variant="subtle" onclick={() => confirmPrune = false}>Cancel</Button>
        <Button variant="destructive" onclick={deletePruned}>Delete</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Restore confirmation -->
{#if confirmRestoreId}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) confirmRestoreId = null; }}>
    <Dialog.Content class="max-w-xs">
      <Dialog.Header>
        <Dialog.Title>Restore Backup?</Dialog.Title>
        <Dialog.Description>
          The current repo, conventions and architecture notes will be replaced by this snapshot. The current state is backed up first, so you can undo this.
        </Dialog.Description>
      </Dialog.Header>
      <Dialog.Footer>
        <Button variant="subtle" onclick={() => confirmRestoreId = null}>Cancel</Button>
        <Button onclick={confirmRestore}>Restore</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Delete archived note confirmation -->
{#if confirmDeleteArchivedPath}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) confirmDeleteArchivedPath = null; }}>
    <Dialog.Content class="max-w-xs" onCloseAutoFocus={afterDeleteQuestion}>
      <Dialog.Header>
        <Dialog.Title>Delete Archived Note?</Dialog.Title>
        <Dialog.Description>
          Delete <span class="text-foreground font-medium">{confirmDeleteArchivedPath}</span>? It's the only copy: backups don't hold archived notes. This cannot be undone.
        </Dialog.Description>
      </Dialog.Header>
      <Dialog.Footer>
        <Button variant="subtle" onclick={() => confirmDeleteArchivedPath = null}>Cancel</Button>
        <Button variant="destructive" onclick={confirmDeleteArchived}>Delete</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Delete confirmation -->
{#if confirmDeletePath}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) confirmDeletePath = null; }}>
    <Dialog.Content class="max-w-xs" onCloseAutoFocus={afterDeleteQuestion}>
      <Dialog.Header>
        <Dialog.Title>Delete Memory File?</Dialog.Title>
        <Dialog.Description>
          Delete <span class="text-foreground font-medium">{confirmDeletePath}</span>? This cannot be undone.
        </Dialog.Description>
      </Dialog.Header>
      <Dialog.Footer>
        <Button variant="subtle" onclick={() => confirmDeletePath = null}>Cancel</Button>
        <Button variant="destructive" onclick={confirmDelete}>Delete</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}
