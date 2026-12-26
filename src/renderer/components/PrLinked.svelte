<script lang="ts">
  /**
   * The projects the thread also works in (docs/linked-projects-plan.md), in
   * the PR tab: one block each (PrLinkedItem). Read only: committing,
   * pushing and PRs in a linked project are the agent's or yours. PrButton
   * keeps their state read.
   */
  import { store } from '../stores/sessions.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import PrLinkedItem from './PrLinkedItem.svelte';
  import PrSection from './PrSection.svelte';

  let { sessionId }: { sessionId: string } = $props();

  let linkedRepos = $derived(store.sessions.find((s) => s.id === sessionId)?.linkedRepos ?? []);
  let statuses = $derived(linkedStore.get(sessionId));
</script>

{#if linkedRepos.length > 0 && statuses.length > 0}
  <PrSection label="Also works in" testid="linked-projects">
    {#each statuses as s (s.repoPath)}
      <PrLinkedItem {sessionId} status={s} />
    {/each}
  </PrSection>
{/if}
