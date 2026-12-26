<script lang="ts">
  /**
   * The PR tab, beside the thread like Changes: for one of the thread's
   * projects, its branch and pull request, from first push to merged
   * (PrCheckout). A thread that works in more than one picks which here.
   */
  import { store } from '../stores/sessions.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { checkoutId } from '../../shared/checkout-id.js';
  import PrCheckout from './PrCheckout.svelte';
  import ProjectSwitch from './ProjectSwitch.svelte';

  let { sessionId }: { sessionId: string } = $props();

  let hasLinked = $derived((store.sessions.find((s) => s.id === sessionId)?.linkedRepos ?? []).length > 0);
  let id = $derived(checkoutId(sessionId, linkedStore.shown(sessionId)));
</script>

<div class="flex h-full flex-col text-xs" role="region" aria-label="Pull request" data-testid="pr-panel">
  {#if hasLinked}
    <div class="flex shrink-0 items-center border-b border-border px-4 py-1 text-muted-foreground">
      <ProjectSwitch {sessionId} testid="pr-project-switch" />
    </div>
  {/if}
  <!-- Another project's is another tab: nothing half done carries over. -->
  {#key id}<PrCheckout {id} />{/key}
</div>
