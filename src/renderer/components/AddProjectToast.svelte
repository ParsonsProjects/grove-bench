<script lang="ts">
  /**
   * A clone while its dialog is closed: how far it is, with Stop, and why it
   * failed. Then the project it added, or one just made, with a way to start
   * its first thread.
   */
  import { addProjectStore as add } from '../stores/addProject.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { movedProjectStore } from '../stores/movedProject.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import { toastTimer } from '../lib/toast-timer.js';
  import type { ClonedProject } from '../../shared/types.js';

  /** One with more to read, or an offer, stays longer. */
  const hold = (project: NonNullable<typeof add.added>) =>
    toastTimer(project.warning || project.moved ? 30_000 : 8_000, () => { if (add.added === project) add.added = null; });

  // Read before the toast goes, as its project goes with it.
  function startThread({ path }: ClonedProject) {
    add.added = null;
    draftStore.open(path);
  }

  function askMoved({ path, moved }: NonNullable<typeof add.added>) {
    if (!moved) return;
    movedProjectStore.ask = { ...moved, repoPath: path };
    add.added = null;
  }
</script>

<!-- Placed by the toast stack in App.svelte. -->
{#if add.cloning && add.view !== 'clone'}
  <div class="animate-in flex max-w-full items-center gap-3 border border-border bg-popover py-1.5 pr-1.5 pl-3 text-xs text-foreground shadow-xl" data-testid="clone-toast">
    <span class="min-w-0">
      <span class="block truncate">{add.cloning.stopping ? 'Stopping' : 'Cloning'} {add.cloning.name}</span>
      <span class="block truncate text-muted-foreground tabular-nums">{add.cloning.progress?.text.split(', ').slice(0, 2).join(', ') ?? 'Connecting'}</span>
    </span>
    <Button size="xs" variant="quiet" onclick={() => { add.view = 'clone'; }}>Show</Button>
    <Button size="xs" variant="quiet" disabled={add.cloning.stopping} onclick={() => void add.stopClone()}>Stop</Button>
  </div>
{:else if add.failed && add.view !== add.failed.way}
  <div class="animate-in border border-border bg-popover shadow-xl" data-testid="clone-toast">
    <Notice tone="danger" title="Couldn't {add.failed.way === 'clone' ? 'clone' : 'make'} {add.failed.name}">
      {#snippet actions()}
        <Button size="2xs" variant="quiet" onclick={() => add.tryAgain()}>Try again</Button>
        <Button size="icon-2xs" variant="quiet" aria-label="Dismiss" onclick={() => { add.failed = null; }}><XIcon /></Button>
      {/snippet}
      <p class="whitespace-pre-line">{add.failed.why}</p>
    </Notice>
  </div>
{/if}
{#if add.added}
  {@const project = add.added}
  <div class="animate-in border border-border bg-popover shadow-xl" {@attach hold(project)} data-testid="project-added-toast">
    <Notice tone={project.warning ? 'warning' : 'success'} title="Added {store.repoDisplayName(project.path)}">
      {#snippet actions()}
        <Button size="2xs" variant="subtle-primary" onclick={() => startThread(project)}>Start a thread</Button>
        <Button size="icon-2xs" variant="quiet" aria-label="Dismiss" onclick={() => { add.added = null; }}><XIcon /></Button>
      {/snippet}
      {#if project.warning}<p class="whitespace-pre-line">{project.warning}</p>{/if}
      {#if project.moved}
        <p>
          A project with this folder name was here before.
          <Button variant="link" size="inline" onclick={() => askMoved(project)}>Did it move?</Button>
        </p>
      {/if}
    </Notice>
  </div>
{/if}
