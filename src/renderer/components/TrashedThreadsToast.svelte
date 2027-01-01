<script lang="ts">
  /**
   * Threads the sweep removed because git no longer lists their worktrees,
   * as when a project is deleted and cloned again. Their files, which may
   * hold work, are in the trash: this says so, and a week from when it is
   * first seen they are deleted. Also threads whose worktree folder was
   * deleted outside the app, with where their commits are, and threads still
   * there whose worktree of a linked project went to the trash. It stays,
   * launch after launch, until closed.
   */
  import { onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
  import XIcon from '@lucide/svelte/icons/x';
  import { toastTimer } from '../lib/toast-timer.js';
  import { nameList } from '../lib/name-list.js';
  import { formatDayTime } from '../lib/message-dates.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { store } from '../stores/sessions.svelte.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { TRASH_RETENTION_MS, type TrashedThread } from '../../shared/types.js';

  let threads = $state<TrashedThread[]>([]);

  /** Read them, and say they were seen only while the window can be: in the
   *  tray, the week would pass unseen. */
  async function read() {
    const seen = document.visibilityState === 'visible';
    try {
      threads = seen ? await window.groveBench.trashedThreadsShown() : await window.groveBench.getTrashedThreads();
    } catch (e) {
      console.error('Could not read the threads in the trash:', e);
    }
  }

  onMount(() => {
    const again = () => void read();
    again();
    document.addEventListener('visibilitychange', again);
    const stop = window.groveBench.onTrashedThreadsChanged(again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      stop();
    };
  });

  /** Those whose files are in the trash, the thread gone with them or not. */
  let inTrash = $derived(threads.filter((t) => t.path));
  let trashed = $derived(inTrash.filter((t) => !t.linked));
  let linked = $derived(inTrash.filter((t) => t.linked));
  /** Their folders were gone already: nothing in the trash. */
  let gone = $derived(threads.filter((t) => !t.path));
  // One thread can have several folders there: its own and linked projects'.
  let names = $derived([...new Set(trashed.map((t) => t.name))]);
  let count = $derived(names.length + gone.length);
  let projects = $derived([...new Set(trashed.map((t) => store.repoDisplayName(t.repoPath)))]);
  let until = $derived(Math.min(...inTrash.map((t) => t.shownAt ?? Infinity)) + TRASH_RETENTION_MS);
  let one = $derived(names.length === 1);

  function close() {
    threads = [];
    window.groveBench.dismissTrashedThreads().catch((e: unknown) => store.setError(errorMessage(e)));
  }

  /** "Fix login (its commits are on feat-a in shop)". */
  function goneLabel(t: TrashedThread): string {
    const project = store.repoDisplayName(t.repoPath);
    return t.branch ? `${t.name} (its commits are on ${t.branch} in ${project})` : `${t.name} in ${project}`;
  }

  /** "billing in Fix login", once for each. */
  let linkedLabels = $derived([...new Set(linked.map((t) => `${store.repoDisplayName(t.repoPath)} in ${t.name}`))]);

  let title = $derived(count > 0
    ? (count === 1 ? '1 thread lost its worktree' : `${count} threads lost their worktrees`)
    : linkedLabels.length === 1 ? "A linked project's worktree is in the trash" : `${linkedLabels.length} linked projects' worktrees are in the trash`);

  function openFolder() {
    window.groveBench.openTrashedThreads().catch((e: unknown) => store.setError(errorMessage(e)));
  }
</script>

{#snippet openAction()}
  <Button size="xs" variant="subtle-primary" onclick={openFolder} title="Show the files in File Explorer">
    <FolderOpenIcon />
    Open folder
  </Button>
{/snippet}

{#if threads.length > 0}
  <!-- Placed by the toast stack in App.svelte. -->
  <div transition:fly={{ y: 8, duration: 140 }} {@attach toastTimer(null, () => {})} data-testid="trashed-threads-toast">
    <div class="bg-popover border border-border shadow-xl">
      <Notice tone="warning" {title} layout="stacked" actions={inTrash.length > 0 ? openAction : undefined}>
        <div class="flex items-start gap-2">
          <div class="flex-1 space-y-1">
            {#if trashed.length > 0}
              <p>
                Git in {nameList(projects)} no longer lists {one ? 'it' : 'them'}, as happens when a project is deleted and cloned again.
                {one ? 'Thread' : 'Threads'}: {nameList(names)}.
              </p>
            {/if}
            {#if linked.length > 0}
              <p>
                {linkedLabels.length === 1 ? 'The worktree of this project was' : 'The worktrees of these projects were'} put in the trash, as {linkedLabels.length === 1 ? 'it' : 'they'} may hold work: {nameList(linkedLabels)}. {new Set(linked.map((t) => t.name)).size === 1 ? 'The thread itself is' : 'The threads themselves are'} still there.
              </p>
            {/if}
            {#if inTrash.length > 0}
              <p>Copy out anything you need: the files are deleted{Number.isFinite(until) ? ` after ${formatDayTime(until)}` : ' in a week'}.</p>
            {/if}
            {#if gone.length > 0}
              <p>
                {gone.length === 1 ? 'The worktree folder of this thread was' : 'The worktree folders of these threads were'} deleted outside Grove Bench, so {gone.length === 1 ? 'it was' : 'they were'} removed: {nameList(gone.map(goneLabel))}.
              </p>
            {/if}
          </div>
          <Button size="icon-2xs" variant="quiet" aria-label="Close" title={inTrash.length > 0 ? 'Close. The files stay until then.' : 'Close'} onclick={close}>
            <XIcon />
          </Button>
        </div>
      </Notice>
    </div>
  </div>
{/if}
