<script lang="ts">
  import { timeAgo } from '../lib/time-ago.js';
  import { untrack } from 'svelte';
  import { memoryStore, type OldNote } from '../stores/memory.svelte.js';
  import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { matchesKey } from '../lib/keyboard-shortcuts.js';
  import { focusWhenDone, moveFocus } from '../lib/return-focus.js';
  import { effectiveCompactTimeoutSeconds } from '../../shared/compact-timeout.js';
  import { memoryPathProblem, stampUpdatedAt } from '../../shared/memory-file.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import CalendarXIcon from '@lucide/svelte/icons/calendar-x';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import HistoryIcon from '@lucide/svelte/icons/history';
  import Minimize2Icon from '@lucide/svelte/icons/minimize-2';
  import MemoryBackupsDialog from './MemoryBackupsDialog.svelte';
  import MemoryCleanupDialog from './MemoryCleanupDialog.svelte';
  import MemoryCompactDialog from './MemoryCompactDialog.svelte';
  import MemoryCompactSteps from './MemoryCompactSteps.svelte';
  import MemoryPromptView from './MemoryPromptView.svelte';
  import MemorySummaryDialog from './MemorySummaryDialog.svelte';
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
  const shownPath = $derived(edit?.path ?? memoryStore.selectedFile?.path ?? null);
  let showNewFile = $state(false);
  let newFilePath = $state('');
  let newFileError = $state('');
  let newFileFolder = $state('repo');
  /** The New file dialog closed because it made the file. */
  let createdFile = false;
  /** The file a delete is asked about, with its project: the panel must never
   *  answer for a file of the same name in another one. `content` is what it
   *  held when asked, and `changed` that this is the second time of asking. */
  let pendingDelete = $state.raw<{ repo: string; path: string; shownPath: string; archived: boolean; content: string; changed?: boolean } | null>(null);
  /** The project whose Backups or Clean up notes dialog is open. */
  let backupsRepo = $state<string | null>(null);
  let cleanupRepo = $state<string | null>(null);
  /** The Archived folder is closed until asked for: it can hold many notes. */
  let archivedOpen = $state(false);

  /** What is typed over the file list. Files with each of its words in their
   *  title, path or description are listed. */
  let filter = $state('');
  let filterInput = $state<HTMLElement | null>(null);
  const words = $derived(filter.toLowerCase().split(/\s+/).filter(Boolean));
  const filtering = $derived(words.length > 0);
  const matches = (...texts: (string | undefined)[]) => {
    const text = texts.join('\n').toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const listed = $derived.by(() => {
    const groups = memoryStore.filesByFolder;
    return memoryStore.folders
      .map((folder) => ({ folder, files: groups[folder].filter((f) => matches(f.title, f.relativePath, f.description)) }))
      .filter((g) => g.files.length > 0);
  });
  const listedArchived = $derived(memoryStore.archived.filter((n) => matches(n.title, n.originalPath, n.description)));

  // Where the keyboard goes when the control it was on goes away.
  let editBox = $state<HTMLTextAreaElement | null>(null);
  let editButton = $state<HTMLElement | null>(null);
  let newFileButton = $state<HTMLElement | null>(null);
  let newFileInput = $state<HTMLElement | null>(null);
  let compactButton = $state<HTMLElement | null>(null);
  let keepFileButton = $state<HTMLElement | null>(null);
  let tree = $state<HTMLElement | null>(null);

  const compactStageLabels: Record<string, string> = {
    pruning: 'archiving expired thread notes',
    planning: 'planning, from every file\'s title and opening',
  };
  const compactingName = $derived(memoryStore.compactingRepo ? store.repoDisplayName(memoryStore.compactingRepo) : '');
  const compactStageLabel = $derived(`Compacting ${compactingName}: ${
    memoryStore.compactStage === 'merging' && memoryStore.compactProgress
      ? `${memoryStore.compactProgress.done} of ${memoryStore.compactProgress.total} ${memoryStore.compactProgress.total === 1 ? 'merge' : 'merges'} done`
      : compactStageLabels[memoryStore.compactStage ?? ''] ?? 'starting'}`);
  /** The steps of the running or last run, when they are this project's. */
  let compactSteps = $derived(
    memoryStore.compactStepsRepo === memoryStore.activeRepo ? memoryStore.compactSteps : []
  );
  const runningHere = $derived(memoryStore.compacting && memoryStore.compactStepsRepo === memoryStore.activeRepo);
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

  /** A dialog over the panel is about the project shown, so the panel stays
   *  on it when another thread opens under them (a notification, the finder). */
  const dialogOpen = $derived(showNewFile || !!pendingDelete || !!backupsRepo || !!cleanupRepo
    || !!viewingStep || !!memoryStore.compactPreview || memoryStore.compactionReviewOpen);
  /** Whether this opening of the panel has loaded a project yet. */
  let loaded = false;

  $effect(() => {
    if (!open) { loaded = false; return; }
    if (!defaultRepo) return;
    const repo = defaultRepo;
    untrack(() => {
      if (unsaved || (loaded && dialogOpen)) return;
      loaded = true;
      edit = null;
      filter = '';
      // What a toast says is in the panel too.
      memoryStore.toast = null;
      void memoryStore.loadForRepo(memoryStore.takeRequestedRepo() ?? repo);
    });
  });

  const fileRows = () => [...(tree?.querySelectorAll<HTMLElement>('[data-path]') ?? [])];
  const fileRow = (path: string | undefined) => fileRows().find((row) => row.dataset.path === path);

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

  function selectFile(path: string, archived = false) {
    if (path === edit?.path) return;
    leaveEdit(() => void memoryStore.readFile(path, archived), () => fileRow(path));
  }

  /** The archived note shown, when the file shown is one. */
  const selectedArchivedNote = $derived(memoryStore.selectedFile?.archived
    ? memoryStore.archived.find((n) => n.relativePath === memoryStore.selectedFile?.path) ?? null
    : null);

  function formatDay(iso: string): string {
    const d = new Date(iso);
    return iso && !Number.isNaN(d.getTime()) ? d.toLocaleDateString() : 'unknown date';
  }

  async function startEdit() {
    if (!memoryStore.selectedFile || memoryStore.selectedFile.archived) return;
    const { path, content } = memoryStore.selectedFile;
    edit = { path, before: content, text: content };
    await moveFocus(() => editBox);
    // At the top, where reading starts, not after the text just filled in
    editBox?.setSelectionRange(0, 0);
  }

  /** Save the edit. If the file isn't as it was when the edit started (an
   *  auto-save or a compaction changed it), ask before writing over it. */
  async function saveEdit(over = false) {
    const current = edit;
    if (!current || memoryStore.saving) return;
    asking = null;
    const focus = focusWhenDone();
    // Dated now, so a note just edited isn't archived as an old one.
    const result = await memoryStore.writeFile(current.path, stampUpdatedAt(current.text), over ? undefined : current.before);
    if (edit !== current) return;
    if (result === 'saved') {
      edit = null;
      asking = null;
      void focus(() => editButton);
    } else if (result === 'refused') {
      asking = { kind: 'overwrite' };
    }
  }

  /** Ctrl+S saves the edit from anywhere in the panel, as in the skill editor. */
  function saveOnCtrlS(e: KeyboardEvent) {
    if (!edit || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || !matchesKey(e, 's')) return;
    e.preventDefault();
    if (!asking) void saveEdit();
  }

  function cancelEdit() {
    const path = edit?.path;
    // Shows the file as it is now, if a compaction hasn't removed it.
    leaveEdit(() => void showFile(path));
  }

  /** Show the file whose edit was left, with the keyboard on its Edit button. */
  async function showFile(path: string | undefined) {
    const focus = focusWhenDone();
    if (path && memoryStore.files.some((f) => f.relativePath === path)) await memoryStore.readFile(path);
    else memoryStore.selectedFile = null;
    void focus(() => editButton, () => fileRow(path), () => newFileButton);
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
    const fullPath = `${newFileFolder}/${name}.md`;
    newFileError = memoryPathProblem(fullPath) ?? '';
    if (newFileError) return;
    const now = new Date().toISOString();
    const content = `---\ntitle: "${name}"\nupdatedAt: "${now}"\n---\n\n`;
    const result = await memoryStore.writeFile(fullPath, content, null);
    if (result === 'refused') {
      newFileError = `${fullPath} already exists. Choose another name.`;
    } else if (result === 'failed') {
      newFileError = memoryStore.error ?? `Couldn't create ${fullPath}.`;
      // Said in the dialog, where the name can be changed.
      memoryStore.error = null;
    } else {
      createdFile = true;
      filter = ''; // so the list shows it
      showNewFile = false;
    }
  }

  function askDelete() {
    const file = memoryStore.selectedFile;
    if (!file || !memoryStore.activeRepo) return;
    pendingDelete = {
      repo: memoryStore.activeRepo,
      path: file.path,
      shownPath: selectedArchivedNote?.originalPath ?? file.path,
      archived: !!file.archived,
      content: file.content,
    };
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    const { repo, path, content } = pendingDelete;
    const target = pendingDelete;
    const at = Math.max(0, fileRows().findIndex((row) => row.dataset.path === path));
    const focus = focusWhenDone();
    const now = await memoryStore.changedSince(repo, path, content);
    // Cancelled, or pressed twice
    if (pendingDelete !== target) return;
    if (now !== null) {
      pendingDelete = { ...target, content: now, changed: true };
      // Off Delete, so a second press meant for the first question does nothing
      void moveFocus(() => keepFileButton);
      return;
    }
    pendingDelete = null;
    await memoryStore.deleteFiles(repo, [target]);
    // The row that took its place, or the last one.
    void focus(() => { const rows = fileRows(); return rows[Math.min(at, rows.length - 1)]; }, () => newFileButton);
  }

  function switchRepo(repoPath: string) {
    leaveEdit(() => { filter = ''; void memoryStore.loadForRepo(repoPath); }, () => document.getElementById('memory-project'));
  }

  async function deleteNotes(repo: string, notes: OldNote[]) {
    cleanupRepo = null;
    await memoryStore.deleteFiles(repo, notes);
  }

  // ─── Budget meter ───
  /** Files in conventions/ there was no room for in full. */
  const unloadedConventions = $derived(memoryStore.stats?.unloadedConventions ?? []);
  const budgetPct = $derived(memoryStore.stats
    ? Math.min(100, Math.round((memoryStore.stats.promptBytes / memoryStore.stats.budgetBytes) * 100))
    : 0);
  const budgetWarn = $derived(budgetPct >= 75);

  function formatKb(bytes: number): string {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
</script>

{#snippet treeRow(path: string, title: string, detail: string | null, tip: string, archived: boolean)}
  <!-- Names wrap: cut short, notes that start alike would look the same. -->
  <Button
    size="xs"
    variant="quiet"
    data-path={path}
    aria-current={shownPath === path}
    onclick={() => selectFile(path, archived)}
    class="h-auto w-full flex-col items-start gap-0 py-1 text-left whitespace-normal {shownPath === path ? 'bg-sidebar-accent text-foreground' : 'hover:bg-sidebar-accent/50'}"
    title={tip}
  >
    <span class="max-w-full break-words">{title}</span>{' '}
    {#if detail}<span class="max-w-full break-words text-micro text-muted-foreground">{detail}</span>{/if}
  </Button>
{/snippet}

<!-- Bound through functions, so a close it holds back for unsaved changes
     leaves the panel open. -->
<Dialog.Root bind:open={() => open, (o) => { if (!o) requestClose(); }}>
  <!-- One height, whatever file is shown, so the panel doesn't jump. -->
  <Dialog.Content
    class="sm:max-w-4xl h-[min(90vh,52rem)] flex flex-col"
    onEscapeKeydown={(e: KeyboardEvent) => {
      if (asking) {
        // A second Escape answers the question with Cancel.
        e.preventDefault();
        keepEditing();
      } else if (filter && document.activeElement === filterInput) {
        e.preventDefault();
        filter = '';
      }
    }}
    onkeydown={saveOnCtrlS}
  >
    <Dialog.Header>
      <Dialog.Title>Project memory</Dialog.Title>
      <Dialog.Description>
        Notes about your project that its agents read and write.
      </Dialog.Description>
    </Dialog.Header>

    <!-- What doesn't fit scrolls, so the files keep a height worth having in
         a small window, even during a run. -->
    <div class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
      {#if store.repos.length > 1}
        <div class="flex items-center gap-2">
          <Label for="memory-project">Project</Label>
          <Select.Root type="single" bind:value={() => memoryStore.activeRepo ?? '', (v: string) => { if (v) switchRepo(v); }}>
            <Select.Trigger id="memory-project" size="sm" class="min-w-0 flex-1">
              {memoryStore.activeRepo ? store.repoDisplayName(memoryStore.activeRepo) : 'Select project'}
            </Select.Trigger>
            <Select.Content>
              {#each store.repos as repo, i (i)}
                <Select.Item value={repo} label={store.repoDisplayName(repo)} />
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      {/if}

      <!-- Budget meter: how much of the agent's system-prompt budget memory uses
           (conventions in full plus one index line per file) -->
      {#if memoryStore.stats}
        {@const stats = memoryStore.stats}
        <div>
          <div class="flex items-center justify-between text-xs mb-1">
            <span
              class="text-muted-foreground"
              title={`The agent gets conventions/ in full and an index of every other file, which it reads when needed.${stats.fullFiles.length > 0 ? ` Loaded in full: ${stats.fullFiles.join(', ')}` : ''}`}
            >
              Agent prompt budget:
              <span class={budgetWarn ? 'text-amber-500 font-medium' : 'text-foreground/80'}>
                {formatKb(stats.promptBytes)} / {formatKb(stats.budgetBytes)}
              </span>
            </span>
            {#if stats.lastCompactedAt}
              <span class="text-muted-foreground">
                Last compacted {timeAgo(stats.lastCompactedAt)}
              </span>
            {/if}
          </div>
          <div class="h-1.5 w-full bg-border overflow-hidden" data-block="empty">
            <div
              class="h-full transition-all {budgetPct >= 100 ? 'bg-destructive' : budgetWarn ? 'bg-amber-500' : 'bg-primary'}"
              data-block="full"
              style="width: {budgetPct}%"
            ></div>
          </div>
          {#if unloadedConventions.length > 0}
            {@const one = unloadedConventions.length === 1}
            <details class="mt-1 text-xs">
              <summary class="cursor-pointer select-none text-amber-500">
                {unloadedConventions.length} {one ? 'convention is' : 'conventions are'} too long to be loaded in full
              </summary>
              <p class="mt-1 text-muted-foreground">
                The agent doesn't get {one ? 'its' : 'their'} text when a thread starts, so it only follows {one ? 'it' : 'them'} if it opens {one ? 'it' : 'them'} itself. Shorten or split {one ? 'it' : 'them'}: {unloadedConventions.join(', ')}
              </p>
            </details>
          {/if}
          {#if stats.unlistedFiles.length > 0}
            <details class="mt-1 text-xs">
              <summary class="cursor-pointer select-none text-amber-500">
                {stats.unlistedFiles.length} {stats.unlistedFiles.length === 1 ? 'file' : 'files'} left out of the agent's index
              </summary>
              <p class="mt-1 text-muted-foreground">
                The agent only finds {stats.unlistedFiles.length === 1 ? 'it' : 'these'} by searching or listing memory: {stats.unlistedFiles.join(', ')}
              </p>
            </details>
          {/if}
        </div>
      {/if}

      <div class="flex min-h-48 flex-1 gap-3 overflow-hidden">
        <!-- File tree sidebar -->
        <div bind:this={tree} class="w-1/3 max-w-64 shrink-0 overflow-auto border-r border-border pr-3">
          <div class="flex items-center justify-between mb-2">
            <SectionLabel>Files</SectionLabel>
            <Button
              size="icon-2xs"
              variant="quiet"
              bind:ref={newFileButton}
              onclick={openNewFile}
              title="New memory file"
              aria-label="New memory file"
            >
              <PlusIcon />
            </Button>
          </div>

          {#if memoryStore.files.length === 0 && memoryStore.archived.length === 0}
            <p class="text-xs text-muted-foreground">{memoryStore.loading ? 'Loading...' : 'No memory files yet. Click + to create one.'}</p>
          {:else}
            <!-- Stays in sight above a long list -->
            <div class="sticky top-0 z-10 bg-background pb-2">
              <Input
                type="search"
                bind:ref={filterInput}
                bind:value={filter}
                placeholder="Filter files"
                aria-label="Filter memory files"
                spellcheck={false}
                autocomplete="off"
                class="h-7 text-xs"
              />
            </div>
            {#if listed.length === 0 && listedArchived.length === 0}
              <p class="text-xs text-muted-foreground" role="status">No file has {words.length === 1 ? 'that word' : 'all those words'} in its name, title or description.</p>
            {/if}
            {#each listed as { folder, files } (folder)}
              <div class="mb-2">
                <span class="text-xs font-medium text-muted-foreground">{folder}/</span>
                {#each files as file (file.relativePath)}
                  {@render treeRow(
                    file.relativePath,
                    file.title || (file.relativePath.split('/').pop()?.replace('.md', '') ?? file.relativePath),
                    null,
                    file.description ? `${file.relativePath}\n${file.description}` : file.relativePath,
                    false,
                  )}
                {/each}
              </div>
            {/each}
            {#if listedArchived.length > 0}
              <!-- A filter opens it, and leaves it as it was after. -->
              <details class="mb-2" bind:open={() => archivedOpen || filtering, (o: boolean) => { if (!filtering) archivedOpen = o; }}>
                <summary
                  class="text-xs font-medium text-muted-foreground cursor-pointer select-none hover:text-foreground"
                  title="Old thread notes, archived when they expired. Agents find them with memory_search, so delete any that are wrong."
                >
                  archived/ ({listedArchived.length})
                </summary>
                {#if archivedOpen || filtering}
                  {#each listedArchived as note (note.relativePath)}
                    {@render treeRow(
                      note.relativePath,
                      note.title,
                      note.originalPath,
                      `Archived ${formatDay(note.archivedAt)}${note.description ? `\n${note.description}` : ''}`,
                      true,
                    )}
                  {/each}
                {/if}
              </details>
            {/if}
          {/if}
        </div>

        {#snippet reaches(path: string)}
          {#if path.toLowerCase().startsWith('conventions/')}
            <p class="text-xs text-muted-foreground mb-2">
              New threads get changes at once, open ones after a /clear or once their agent restarts.
            </p>
          {/if}
        {/snippet}

        <!-- File content area -->
        <div class="flex-1 min-w-0 flex flex-col overflow-hidden">
          {#if edit}
            <div class="flex items-center justify-between gap-2 mb-2">
              <span class="text-xs text-muted-foreground truncate" title={edit.path}>{edit.path}</span>
              <div class="flex items-center gap-1 shrink-0">
                <Button size="sm" variant="quiet" onclick={cancelEdit} disabled={!!asking}>Cancel</Button>
                <Button size="sm" onclick={() => saveEdit()} busy={memoryStore.saving} disabled={!!asking}>
                  {memoryStore.saving ? 'Saving...' : 'Save'}
                </Button>
              </div>
            </div>
            {@render reaches(edit.path)}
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
            {@const file = memoryStore.selectedFile}
            {@const path = selectedArchivedNote?.originalPath ?? file.path}
            <div class="flex items-center justify-between gap-2 mb-2">
              <span class="text-xs text-muted-foreground truncate" title={path}>{path}</span>
              <div class="flex items-center gap-1 shrink-0">
                {#if !file.archived}
                  <Button size="sm" variant="quiet" bind:ref={editButton} onclick={startEdit}>Edit</Button>
                {/if}
                <Button size="sm" variant="outline-destructive" onclick={askDelete}>Delete</Button>
              </div>
            </div>

            {#if !file.archived}
              {@render reaches(file.path)}
            {:else}
              <p class="text-xs text-muted-foreground mb-2">
                Thread note{selectedArchivedNote ? `, archived ${formatDay(selectedArchivedNote.archivedAt)}` : ', archived'}.
                Read-only. Agents can still find it by searching memory and may take it as current, so delete it if it's wrong.
              </p>
            {/if}

            <pre class="flex-1 overflow-auto text-sm text-foreground/80 whitespace-pre-wrap p-2 bg-card border border-border">{file.content}</pre>
          {:else}
            <div class="flex-1 flex items-center justify-center">
              <p class="text-sm text-muted-foreground">Select a memory file to view or edit</p>
            </div>
          {/if}
        </div>
      </div>

      <!-- Each on its own, so an error never hides the run's Cancel. -->
      {#if memoryStore.error}
        <Notice tone="danger"><p>{memoryStore.error}</p></Notice>
      {/if}
      {#if memoryStore.runProblem}
        {@const problem = memoryStore.runProblem}
        <Notice tone="danger">
          {#snippet actions()}
            <Button size="2xs" variant="quiet" onclick={() => { memoryStore.runProblem = null; }}>Dismiss</Button>
          {/snippet}
          <p>{memoryStore.named(problem.repo, problem.text)}</p>
        </Notice>
      {/if}
      <!-- Read out as it changes; the clock beside it isn't. -->
      <p class="sr-only" aria-live="polite">{memoryStore.compacting ? compactStageLabel : ''} {memoryStore.message ?? ''}</p>
      {#if memoryStore.message}
        <p class="text-xs text-muted-foreground">{memoryStore.message}</p>
      {/if}
      {#if memoryStore.compacting}
        <div class="flex items-center gap-3">
          <Pulse size="xs" />
          <p class="text-xs text-muted-foreground flex-1">
            {compactStageLabel} · {formatElapsed(memoryStore.compactElapsedSeconds)}
            (each step stops after {formatElapsed(compactTimeoutSeconds)}). You can close this panel: it carries on, and tells you when it ends.
          </p>
          <Button
            size="2xs"
            variant="outline-destructive"
            onclick={() => { void memoryStore.cancelCompact(); void moveFocus(() => compactButton); }}
            aria-label="Cancel the compaction of {compactingName}"
            title="Stop now. Steps already finished stay applied, and Undo reverts them."
          >
            Cancel
          </Button>
        </div>
      {:else if memoryStore.compactionIsHere && !memoryStore.compactionReviewOpen}
        <!-- It finished while something was being typed or with the panel
             closed, or its summary was closed without a decision -->
        <p class="text-xs text-muted-foreground" role="status">
          {memoryStore.compactionSummary}
          <Button variant="link" size="inline" class="text-xs" onclick={() => memoryStore.reviewCompaction()}>Review</Button>
        </p>
      {/if}

      {#if compactSteps.length > 0}
        <details class="text-xs">
          <summary class="cursor-pointer text-muted-foreground hover:text-foreground select-none">
            {runningHere
              ? `Model calls (${compactSteps.filter((s) => s.state === 'running').length} running, ${compactSteps.filter((s) => s.state !== 'running').length} ended)`
              : `Last run's model calls (${compactSteps.length})`}
          </summary>
          <div class="mt-1">
            <MemoryCompactSteps steps={compactSteps} now={memoryStore.compactNow} onview={viewStep} />
          </div>
        </details>
      {/if}
    </div>

    <Dialog.Footer class="flex-row flex-wrap justify-between sm:justify-between">
      <div class="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="subtle"
          bind:ref={compactButton}
          onclick={() => memoryStore.openCompactPreview()}
          busy={memoryStore.compacting || memoryStore.compactPreviewLoading}
          disabled={memoryStore.files.length === 0}
          title={memoryStore.compacting
            ? `Compacting ${compactingName}`
            : 'Merge overlapping notes, resolve contradictions, and describe files that have no description. Shows what it will use before it starts.'}
        >
          <Minimize2Icon />Compact
        </Button>
        <Button
          size="sm"
          variant="subtle"
          onclick={() => { backupsRepo = memoryStore.activeRepo; }}
          disabled={!memoryStore.activeRepo}
          title="View and restore the snapshots taken before each compaction"
        >
          <HistoryIcon />Backups
        </Button>
        <Button
          size="sm"
          variant="subtle"
          onclick={() => { cleanupRepo = memoryStore.activeRepo; }}
          disabled={!memoryStore.activeRepo}
          title="Review and delete old thread notes, archived ones too. Your threads are never touched."
        >
          <CalendarXIcon />Clean up notes
        </Button>
      </div>
      <Button size="sm" variant="secondary" onclick={requestClose}>Close</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

{#if showNewFile}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) showNewFile = false; }}>
    <Dialog.Content
      class="max-w-xs"
      onOpenAutoFocus={(e: Event) => { e.preventDefault(); newFileInput?.focus(); }}
      onCloseAutoFocus={(e: Event) => {
        // Back to New, or on to the file it made. (The control that had the
        // keyboard may be the question about unsaved changes, now gone.)
        e.preventDefault();
        void moveFocus(() => (createdFile ? editButton : null), () => newFileButton);
      }}
    >
      <Dialog.Header>
        <Dialog.Title>New memory file</Dialog.Title>
      </Dialog.Header>
      <div class="flex flex-col gap-3">
        <div>
          <Label for="memory-new-folder" class="mb-1 block">Folder</Label>
          <Select.Root type="single" value={newFileFolder} onValueChange={(v: string) => { if (v) newFileFolder = v; }}>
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
          <Label for="memory-new-file-name" class="mb-1 block">File name</Label>
          <Input
            id="memory-new-file-name"
            type="text"
            bind:ref={newFileInput}
            bind:value={newFilePath}
            placeholder="e.g. release-steps"
            aria-invalid={!!newFileError}
            aria-describedby="memory-new-file-note"
            onkeydown={(e: KeyboardEvent) => { if (e.key === 'Enter') void createNewFile(); }}
          />
          {#if newFileError}
            <span id="memory-new-file-note" class="text-xs text-destructive mt-1" role="alert">{newFileError}</span>
          {:else}
            <span id="memory-new-file-note" class="text-xs text-muted-foreground mt-1">.md will be added automatically</span>
          {/if}
        </div>
      </div>
      <Dialog.Footer>
        <Button size="sm" variant="subtle" onclick={() => showNewFile = false}>Cancel</Button>
        <Button size="sm" onclick={createNewFile} busy={memoryStore.saving} disabled={!newFilePath.trim()}>Create</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Before a run: agent, model for this run, planning prompt -->
{#if open && memoryStore.compactPreview}
  <MemoryCompactDialog
    preview={memoryStore.compactPreview}
    project={store.repoDisplayName(memoryStore.compactPreviewRepo ?? '')}
    changed={memoryStore.compactPreviewChanged}
    model={memoryStore.compactPreviewModel}
    onstart={(model: string | undefined) => memoryStore.compact(model)}
    oncancel={() => memoryStore.closeCompactPreview()}
  />
{/if}

<!-- One compaction step's prompt -->
{#if viewingStep}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) viewingStepIndex = null; }}>
    <Dialog.Content class="sm:max-w-2xl max-h-[90vh] flex flex-col">
      <Dialog.Header>
        <Dialog.Title>{viewingStep.label}</Dialog.Title>
        <Dialog.Description>
          {viewingStep.state} · model {viewingStep.model ?? "the agent's default"} · {stepTiming(viewingStep, memoryStore.compactNow)}{viewingStep.detail ? ` · ${viewingStep.detail}` : ''}
        </Dialog.Description>
      </Dialog.Header>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <MemoryPromptView systemPrompt={viewingStep.systemPrompt} userMessage={viewingStep.userMessage} maxHeight="max-h-[55vh]" />
      </div>
      <Dialog.Footer>
        <Button size="sm" variant="secondary" onclick={() => viewingStepIndex = null}>Close</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Only over the open panel: a run that ends with it closed says so in a toast. -->
{#if open && memoryStore.compactionReviewOpen && memoryStore.lastCompaction && memoryStore.lastCompactionRepo}
  <MemorySummaryDialog
    status={memoryStore.lastCompaction}
    repo={memoryStore.lastCompactionRepo}
    onclose={() => memoryStore.closeReview()}
    onkeep={() => memoryStore.dismissCompaction()}
    back={() => compactButton}
  />
{/if}

{#if backupsRepo}
  <MemoryBackupsDialog repo={backupsRepo} onclose={() => { backupsRepo = null; }} />
{/if}

{#if cleanupRepo}
  {@const repo = cleanupRepo}
  <MemoryCleanupDialog onclose={() => { cleanupRepo = null; }} ondelete={(notes: OldNote[]) => deleteNotes(repo, notes)} />
{/if}

{#if pendingDelete}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) pendingDelete = null; }}>
    <Dialog.Content class="max-w-sm">
      <Dialog.Header>
        <Dialog.Title>{pendingDelete.archived ? 'Delete archived note?' : 'Delete memory file?'}</Dialog.Title>
        <Dialog.Description class="break-words">
          Delete <span class="text-foreground font-medium">{pendingDelete.shownPath}</span>
          from {store.repoDisplayName(pendingDelete.repo)}?
          {pendingDelete.archived ? "It's the only copy: backups don't hold thread notes. " : ''}This cannot be undone.
        </Dialog.Description>
      </Dialog.Header>
      {#if pendingDelete.changed}
        <Notice tone="warning"><p>It was changed while you were looking at it, so it wasn't deleted. This is what it says now:</p></Notice>
        <pre class="max-h-40 overflow-auto text-xs text-foreground/80 whitespace-pre-wrap p-1.5 bg-card border border-border">{pendingDelete.content}</pre>
      {/if}
      <Dialog.Footer>
        <Button size="sm" variant="subtle" bind:ref={keepFileButton} onclick={() => pendingDelete = null}>Cancel</Button>
        <Button size="sm" variant="destructive" onclick={confirmDelete}>Delete</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}
