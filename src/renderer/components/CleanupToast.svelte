<script lang="ts">
  /**
   * Says how a Clean Up Old Threads run went once it ends: how many threads
   * went, which couldn't be removed (with why), and which were left alone
   * because they were opened again meanwhile. Shown whether or not its
   * dialog is still open, since the run carries on with it closed. Also names
   * the branches that were kept though asked to go, after any delete, one the
   * sweep finished later among them.
   */
  import { onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import { cleanupStore } from '../stores/cleanup.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import { toastTimer } from '../lib/toast-timer.js';
  import { nameList } from '../lib/name-list.js';
  import type { KeptBranch } from '../../shared/types.js';

  const threads = (n: number) => `${n} ${n === 1 ? 'thread' : 'threads'}`;

  /** Failures, and branches kept, linger longer so they aren't missed (as MemoryToast). */
  const hold = (result: typeof cleanupStore.result, kept: KeptBranch[]) =>
    toastTimer(result?.failed.length || kept.length ? 12_000 : 6_000, () => {
      if (cleanupStore.result === result && cleanupStore.kept === kept) cleanupStore.dismiss();
    });

  /** Those main has nobody else to tell of, once the window can be seen: the
   *  toast goes by itself. */
  async function takeKept() {
    if (document.visibilityState !== 'visible') return;
    try {
      const more = await window.groveBench.takeKeptBranches();
      if (more.length > 0) cleanupStore.kept = [...cleanupStore.kept, ...more];
    } catch (e) {
      console.error('Could not read the branches that were kept:', e);
    }
  }

  onMount(() => {
    const again = () => void takeKept();
    again();
    document.addEventListener('visibilitychange', again);
    const stop = window.groveBench.onBranchesKept(again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      stop();
    };
  });

  /** Why each was kept, for one and for several. */
  const KEPT_WHY: Record<KeptBranch['reason'], [one: string, many: string]> = {
    unmerged: ["it has work that isn't merged", "they have work that isn't merged"],
    inUse: ['it is checked out somewhere else', 'they are checked out somewhere else'],
    base: ["it is the project's base branch", "they are their projects' base branches"],
    failed: ["git couldn't delete it", "git couldn't delete them"],
  };
  /** "Kept a and b: they have work that isn't merged", a line for each reason. */
  const keptLines = $derived.by(() => {
    const kept = cleanupStore.kept;
    const projects = new Set(kept.map((k) => k.repoPath));
    const name = (k: KeptBranch) => (projects.size > 1 ? `${k.branch} in ${store.repoDisplayName(k.repoPath)}` : k.branch);
    return (Object.keys(KEPT_WHY) as Array<KeptBranch['reason']>).flatMap((reason) => {
      const names = [...new Set(kept.filter((k) => k.reason === reason).map(name))];
      return names.length > 0 ? [`Kept ${nameList(names)}: ${KEPT_WHY[reason][names.length === 1 ? 0 : 1]}.`] : [];
    });
  });
</script>

{#if cleanupStore.result || (!cleanupStore.running && cleanupStore.kept.length > 0)}
  {@const result = cleanupStore.result ?? { removed: 0, failed: [], skipped: [] }}
  {@const failed = result.failed}
  {@const skipped = result.skipped}
  {@const total = result.removed + failed.length + skipped.length}
  <!-- Placed by the toast stack in App.svelte. -->
  <div transition:fly={{ y: 8, duration: 140 }} {@attach hold(cleanupStore.result, cleanupStore.kept)} data-testid="cleanup-toast">
    <div class="bg-popover border border-border shadow-xl">
      <Notice
        tone={failed.length > 0
          ? (result.removed === 0 && skipped.length === 0 ? 'danger' : 'warning')
          : skipped.length > 0 || keptLines.length > 0 ? 'info' : 'success'}
        title={total === 0
          ? "Some branches weren't deleted"
          : result.removed === total
          ? `Removed ${threads(result.removed)}`
          : failed.length === total
            ? `Couldn't remove ${threads(failed.length)}`
            : `Removed ${result.removed} of ${threads(total)}`}
      >
        {#snippet actions()}
          <Button size="icon-2xs" variant="quiet" aria-label="Dismiss" onclick={() => cleanupStore.dismiss()}>
            <XIcon />
          </Button>
        {/snippet}
        {#if failed.length > 0}
          <p>
            Couldn't remove {failed.map((f) => f.label).join(', ')}: {failed[0].error}{failed.length > 1 && failed.some((f) => f.error !== failed[0].error) ? ' (and other errors)' : ''}
          </p>
          <p>{failed.length === 1 ? 'It stays' : 'They stay'} in the list for next time.</p>
        {/if}
        {#if skipped.length > 0}
          <p>Left {skipped.join(', ')} alone: {skipped.length === 1 ? 'it was' : 'they were'} opened again during the clean-up.</p>
        {/if}
        {#each keptLines as line (line)}
          <p>{line}</p>
        {/each}
      </Notice>
    </div>
  </div>
{/if}
