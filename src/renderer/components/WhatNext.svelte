<script lang="ts">
  /**
   * Over the message box once the agent has finished: the one or two things
   * that usually come next, from what the thread did. Look at the files it
   * changed, take the branch's next step (lib/next-step.ts, the same one
   * the PR tab leads with, which opens to confirm it), or nothing at
   * all when neither applies. Done is always in the header.
   */
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { threadWorking } from '../lib/thread-working.js';
  import { hasAgentReply } from '../lib/message-view.js';
  import { nextBranchStep, openNextStep } from '../lib/next-step.js';
  import { openPanel } from '../lib/open-panel.js';
  import FileDiffIcon from '@lucide/svelte/icons/file-diff';
  import GitBranchIcon from '@lucide/svelte/icons/git-branch';
  import { Button } from '$lib/components/ui/button/index.js';

  let { sessionId }: { sessionId: string } = $props();

  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let idle = $derived(
    (session?.status === 'running' || session?.status === 'sleeping')
      && !threadWorking(sessionId)
      && !messageStore.needsInput(sessionId)
      && hasAgentReply(messageStore.getMessages(sessionId)),
  );
  let ownFiles = $derived(gitStatusStore.getChanged(sessionId).length);
  /** Those in linked projects too, as the header counts them. */
  let files = $derived(ownFiles + linkedStore.uncommitted(sessionId));
  let looking = $derived(['changes', 'checkpoints'].includes(messageStore.getActiveTab(sessionId)));
  let next = $derived(nextBranchStep(sessionId));

  /** Changes, on a project that has some: the one picked there, else the
   *  thread's own, else the first linked one. */
  function look() {
    const changed = linkedStore.get(sessionId).filter((l) => l.uncommitted).map((l) => l.repoPath);
    const picked = linkedStore.shown(sessionId);
    if (picked === null ? ownFiles === 0 : !changed.includes(picked)) linkedStore.show(sessionId, ownFiles > 0 ? null : changed[0] ?? null);
    openPanel(sessionId, 'changes');
  }
</script>

{#if idle && ((files > 0 && !looking) || next)}
  <div class="flex flex-wrap items-center gap-2 px-4 pt-3 text-xs text-muted-foreground" data-testid="what-next">
    <span>What next?</span>
    {#if files > 0 && !looking}
      <Button variant="subtle" size="xs" onclick={look}><FileDiffIcon />Look at {files} changed file{files === 1 ? '' : 's'}</Button>
    {/if}
    {#if next}
      {@const step = next}
      <Button variant="subtle-primary" size="xs" onclick={() => openNextStep(sessionId, step)} title={step.headline}><GitBranchIcon />{step.text}</Button>
    {/if}
  </div>
{/if}
