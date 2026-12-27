<script lang="ts">
  /**
   * Over the message box once the agent has finished: the one or two things
   * that usually come next, from what the thread did. Look at the files it
   * changed, take the branch's next step (lib/ship-track.ts, the same one
   * the PR tab leads with, which opens to confirm it), or nothing at
   * all when neither applies. Done is always in the header.
   */
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { parseCheckoutId } from '../../shared/checkout-id.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { threadWorking } from '../lib/thread-working.js';
  import { hasAgentReply } from '../lib/message-view.js';
  import type { ShipAction } from '../lib/ship-track.js';
  import FileDiffIcon from '@lucide/svelte/icons/file-diff';
  import GitBranchIcon from '@lucide/svelte/icons/git-branch';
  import { Button } from '$lib/components/ui/button/index.js';

  let { sessionId }: { sessionId: string } = $props();

  /** Each opens the PR tab, where the step itself is one press. Those
   *  missing need nothing from you, or are what Done is for. */
  const STEP: Partial<Record<ShipAction, string>> = {
    'push': 'Push…',
    'retry-push': 'Push again…',
    'create-pr': 'Create a pull request…',
    'fix-ci': 'Fix the checks…',
    'address-reviews': 'Answer the review…',
    'open-pr': 'Sort out the pull request…',
    'resolve-conflicts': 'Resolve the conflicts…',
    'catch-up': 'Sort out the push…',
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
  /** The first of the thread's projects with a step to take, its own first. */
  let next = $derived.by(() => {
    if (session?.noGit || messageStore.getActiveTab(sessionId) === 'pr') return null;
    for (const id of prStore.checkouts(sessionId)) {
      const track = prStore.branchShip(id).track;
      const text = track.actionable && track.next?.action ? STEP[track.next.action] : undefined;
      if (!text) continue;
      const { linkedRepo } = parseCheckoutId(id);
      const project = linkedRepo ? store.repoDisplayName(linkedRepo) : null;
      return { linkedRepo, text: project ? `${project}: ${text}` : text, headline: track.next?.headline };
    }
    return null;
  });

  function openPr(linkedRepo: string | null) {
    linkedStore.show(sessionId, linkedRepo);
    messageStore.setActiveTab(sessionId, 'pr');
  }

  function lookAtChanges() {
    messageStore.setActiveTab(sessionId, 'changes');
    void gitStatusStore.refresh(sessionId);
  }
</script>

{#if idle && ((files > 0 && !looking) || next)}
  <div class="flex flex-wrap items-center gap-2 px-4 pt-3 text-xs text-muted-foreground" data-testid="what-next">
    <span>What next?</span>
    {#if files > 0 && !looking}
      <Button variant="subtle" size="xs" onclick={lookAtChanges}><FileDiffIcon />Look at {files} changed file{files === 1 ? '' : 's'}</Button>
    {/if}
    {#if next}
      {@const { linkedRepo, text, headline } = next}
      <Button variant="subtle-primary" size="xs" onclick={() => openPr(linkedRepo)} title={headline}><GitBranchIcon />{text}</Button>
    {/if}
  </div>
{/if}
