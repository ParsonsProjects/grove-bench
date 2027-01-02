<script lang="ts">
  /**
   * Asks before a thread stops working in one of its linked projects
   * (docs/linked-projects-plan.md), saying what would be lost with its
   * worktree there.
   */
  import { onMount } from 'svelte';
  import type { LinkedProjectStatus } from '../../shared/types.js';
  import { checkoutId } from '../../shared/checkout-id.js';
  import { store } from '../stores/sessions.svelte.js';
  import { linkedStore, linkUnread, linkBranchUnread } from '../stores/linked.svelte.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { nameList } from '../lib/name-list.js';
  import { withoutMerged } from '../lib/unmerged-commits.js';
  import { stripIpcErrorPrefix } from '$lib/mcp-errors.js';
  import { errorMessage } from '../../shared/error-message.js';

  /** Main kills each git command the check runs after this, as for Delete. */
  const CHECK_TIMEOUT_MS = 15_000;

  let { sessionId, status, onclose }: { sessionId: string; status: LinkedProjectStatus; onclose: () => void } = $props();

  /** Read again as the dialog opens, so its warnings are current, with what
   *  the header's list leaves out (submodules). One that can't be read again
   *  may hold changes: it says so. */
  let checked = $state<LinkedProjectStatus | null>(null);
  let s = $derived(checked ?? status);
  let checking = $state(true);
  let deleteBranch = $state(false);
  let removing = $state(false);
  let error = $state('');
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  let name = $derived(store.nameInThread(sessionId, s.repoPath));

  onMount(() => {
    const { repoPath } = status;
    void window.groveBench.getLinkedStatus(sessionId, { timeout: CHECK_TIMEOUT_MS, loose: true })
      .then((all) => withoutMerged(sessionId, all.filter((l) => l.repoPath === repoPath), { timeout: CHECK_TIMEOUT_MS }))
      .then((all) => { checked = all[0] ?? null; })
      .catch(() => { checked = { ...status, uncommitted: null, unmerged: status.unmerged || null }; })
      .finally(() => { checking = false; });
  });

  async function remove() {
    if (removing || isRunning) return;
    removing = true;
    error = '';
    const repo = s.repoPath;
    try {
      await linkedStore.unlink(sessionId, repo, deleteBranch);
      prStore.clearCheckout(checkoutId(sessionId, repo));
      onclose();
    } catch (e) {
      error = stripIpcErrorPrefix(errorMessage(e));
    } finally {
      removing = false;
    }
  }
</script>

<Dialog.Root open={true} onOpenChange={(o) => { if (!o && !removing) onclose(); }}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>Remove {name} from this thread?</Dialog.Title>
      <Dialog.Description>
        This removes the thread's worktree of {name}. The project's own folder isn't touched. The agent restarts on
        this thread to drop the folder, and keeps the conversation.
      </Dialog.Description>
    </Dialog.Header>
    {#if !checking}
      {#if s.projectMissing && !s.missing}
        <p class="text-xs text-amber-500 mt-1" role="alert" data-testid="remove-project-missing">
          {name}'s own folder isn't at {s.repoPath}, so the worktree couldn't be checked for uncommitted changes or commits.
          If you moved that folder, or its drive isn't connected, put that right first. If you remove it now, the worktree's
          files go to the trash, and a notice says where they are and until when.
        </p>
      {:else if s.away}
        <p class="text-xs text-amber-500 mt-1" role="alert" data-testid="remove-away">
          The worktree is on a drive that isn't connected, so it can't be checked or removed. Connect the drive, then open this again.
        </p>
      {:else if s.missing}
        <p class="text-xs text-muted-foreground mt-1" data-testid="remove-gone">
          The worktree was deleted already, so there are no files to lose there.{#if deleteBranch}{' '}The branch only goes if it's merged.{/if}
        </p>
      {:else if linkUnread(s)}
        <p class="text-xs text-amber-500 mt-1" role="alert">
          Couldn't check the worktree for uncommitted changes. Any it has will be lost.
        </p>
      {:else if s.uncommitted}
        <p class="text-xs text-amber-500 mt-1" role="alert" data-testid="remove-uncommitted">
          {s.uncommitted} {s.uncommitted === 1 ? 'file has' : 'files have'} uncommitted changes there that will be lost.
        </p>
      {/if}
      {#if s.loose}
        <p class="text-xs text-amber-500 mt-1" role="alert" data-testid="remove-loose">
          {s.loose} {s.loose === 1 ? "commit there isn't" : "commits there aren't"} on any branch, so removing the worktree can lose {s.loose === 1 ? 'it' : 'them'}.
        </p>
      {/if}
      {#if s.submoduleCommits}
        <p class="text-xs text-amber-500 mt-1" role="alert" data-testid="remove-submodule">
          {s.submoduleCommits} {s.submoduleCommits === 1 ? 'commit or stash' : 'commits or stashes'} in its submodules, or in other repositories inside it, {s.submoduleCommits === 1 ? "isn't" : "aren't"} pushed, so removing the worktree can lose {s.submoduleCommits === 1 ? 'it' : 'them'}.
        </p>
      {/if}
      {#if s.ignored?.length}
        <p class="text-xs text-muted-foreground mt-1" title={s.ignored.join('\n')} data-testid="remove-ignored">
          Files git ignores there go too: {nameList(s.ignored)}.
        </p>
      {/if}
    {/if}
    {#if !s.projectMissing && !s.away}
      <label class="flex items-center gap-2 text-sm text-muted-foreground mt-2 cursor-pointer">
        <Checkbox bind:checked={deleteBranch} disabled={removing} />
        Also delete the branch in {name}, if this thread made it
      </label>
    {/if}
    {#if deleteBranch && !checking && !s.projectMissing && linkBranchUnread(s)}
      <p class="text-xs text-amber-500 mt-1" role="alert" data-testid="remove-unmerged-failed">
        Couldn't check whether its branch has commits that aren't on the default branch. Unless you've pushed them,
        deleting the branch can lose them.
      </p>
    {:else if deleteBranch && !checking && s.unmerged && s.base}
      <p class="text-xs text-amber-500 mt-1" role="alert">
        {s.unmerged} {s.unmerged === 1 ? 'commit' : 'commits'} on {s.branch ?? 'its branch'}
        {s.unmerged === 1 ? "isn't" : "aren't"} on {s.base} yet. Unless you've pushed {s.unmerged === 1 ? 'it' : 'them'},
        deleting the branch can lose {s.unmerged === 1 ? 'it' : 'them'}.
      </p>
    {/if}
    {#if isRunning}
      <p class="text-xs text-amber-500 mt-1" role="alert">Remove it once the agent finishes this turn.</p>
    {/if}
    {#if error}
      <p class="text-xs text-destructive mt-1" role="alert">{error}</p>
    {/if}
    <Dialog.Footer>
      <Button variant="secondary" onclick={onclose} disabled={removing}>Cancel</Button>
      <Button variant="destructive" onclick={remove} busy={removing} disabled={checking || isRunning || s.away === true}>
        {removing ? 'Removing…' : checking ? 'Checking…' : 'Remove'}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
