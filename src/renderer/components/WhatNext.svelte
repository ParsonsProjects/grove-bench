<script lang="ts">
  /**
   * Over the message box once the agent has finished: the one or two things
   * that usually come next, from what the thread did. Look at the files it
   * changed, take the branch's next step (lib/ship-track.ts, the same one
   * the branch popup leads with, which opens to confirm it), or nothing at
   * all when neither applies. Done is always in the header.
   */
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { threadActionsStore } from '../stores/threadActions.svelte.js';
  import { threadWorking } from '../lib/thread-working.js';
  import { hasAgentReply } from '../lib/message-view.js';
  import type { ShipAction } from '../lib/ship-track.js';
  import FileDiffIcon from '@lucide/svelte/icons/file-diff';
  import GitBranchIcon from '@lucide/svelte/icons/git-branch';
  import { Button } from '$lib/components/ui/button/index.js';

  let { sessionId }: { sessionId: string } = $props();

  /** Each opens the branch popup, where the step itself is one press. Those
   *  missing need nothing from you, or are what Done is for. */
  const STEP: Partial<Record<ShipAction, string>> = {
    'push': 'Push…',
    'retry-push': 'Push again…',
    'create-pr': 'Create a pull request…',
    'fix-ci': 'Fix the checks…',
    'address-reviews': 'Answer the review…',
    'open-pr': 'Sort out the pull request…',
    'merge': 'Merge…',
    'mark-ready': 'Mark ready for review…',
    'update-branch': 'Update the branch…',
  };

  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let idle = $derived(
    (session?.status === 'running' || session?.status === 'sleeping')
      && !threadWorking(sessionId)
      && !messageStore.needsInput(sessionId)
      && hasAgentReply(messageStore.getMessages(sessionId)),
  );
  let files = $derived(gitStatusStore.getStatus(sessionId).entries.length);
  let looking = $derived(['changes', 'checkpoints'].includes(messageStore.getActiveTab(sessionId)));
  let track = $derived(session?.noGit ? null : prStore.branchShip(sessionId).track);
  let step = $derived(track?.actionable && track.next?.action ? STEP[track.next.action] : undefined);

  function lookAtChanges() {
    messageStore.setActiveTab(sessionId, 'changes');
    void gitStatusStore.refresh(sessionId);
  }
</script>

{#if idle && ((files > 0 && !looking) || step)}
  <div class="flex flex-wrap items-center gap-2 px-4 pt-3 text-xs text-muted-foreground" data-testid="what-next">
    <span>What next?</span>
    {#if files > 0 && !looking}
      <Button variant="subtle" size="xs" onclick={lookAtChanges}><FileDiffIcon />Look at {files} changed file{files === 1 ? '' : 's'}</Button>
    {/if}
    {#if step}
      <Button variant="subtle-primary" size="xs" onclick={() => threadActionsStore.openBranchPopup(sessionId)} title={track?.next?.headline}><GitBranchIcon />{step}</Button>
    {/if}
  </div>
{/if}
