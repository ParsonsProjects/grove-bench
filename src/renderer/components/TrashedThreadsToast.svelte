<script lang="ts">
  /**
   * Threads the sweep removed because git no longer lists their worktrees,
   * as when a project is deleted and cloned again. Their files, which may
   * hold work, are in the trash: this says so, and a week from when it is
   * first seen they are deleted. It stays, launch after launch, until closed.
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

  // One thread can have several folders there: its own and linked projects'.
  let names = $derived([...new Set(threads.map((t) => t.name))]);
  let projects = $derived([...new Set(threads.map((t) => store.repoDisplayName(t.repoPath)))]);
  let until = $derived(Math.min(...threads.map((t) => t.shownAt ?? Infinity)) + TRASH_RETENTION_MS);
  let one = $derived(names.length === 1);

  function close() {
    threads = [];
    window.groveBench.dismissTrashedThreads().catch((e: unknown) => store.setError(errorMessage(e)));
  }

  function openFolder() {
    window.groveBench.openTrashedThreads().catch((e: unknown) => store.setError(errorMessage(e)));
  }
</script>

{#if threads.length > 0}
  <!-- Placed by the toast stack in App.svelte. -->
  <div transition:fly={{ y: 8, duration: 140 }} {@attach toastTimer(null, () => {})} data-testid="trashed-threads-toast">
    <div class="bg-popover border border-border shadow-xl">
      <Notice tone="warning" title={one ? '1 thread lost its worktree' : `${names.length} threads lost their worktrees`} layout="stacked">
        {#snippet actions()}
          <Button size="xs" variant="subtle-primary" onclick={openFolder} title="Show the files in File Explorer">
            <FolderOpenIcon />
            Open folder
          </Button>
        {/snippet}
        <div class="flex items-start gap-2">
          <p class="flex-1">
            Git in {nameList(projects)} no longer lists {one ? 'it' : 'them'}, as happens when a project is deleted and cloned again.
            {one ? 'Thread' : 'Threads'}: {nameList(names)}.
            Copy out anything you need: the files are deleted{Number.isFinite(until) ? ` after ${formatDayTime(until)}` : ' in a week'}.
          </p>
          <Button size="icon-2xs" variant="quiet" aria-label="Close" title="Close. The files stay until then." onclick={close}>
            <XIcon />
          </Button>
        </div>
      </Notice>
    </div>
  </div>
{/if}
