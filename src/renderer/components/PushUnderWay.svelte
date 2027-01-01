<script lang="ts">
  /**
   * A push under way, said with its Stop: in the Branch tab's foot and in the
   * Create PR dialog. It has no time limit, as a pre-push hook can run a long
   * test suite, and can wait for a sign-in for ever.
   */
  import { Button } from '$lib/components/ui/button/index.js';
  import { prStore } from '../stores/pr.svelte.js';

  let { id }: {
    /** The checkout (shared/checkout-id.ts). */
    id: string;
  } = $props();

  let creating = $derived(prStore.isUnderWay(id, 'create'));
  let stop = $derived(prStore.pushStop(id));
  let words = $derived(
    stop === 'late' ? (creating ? "The branch is pushed. Making the pull request, which can't be stopped." : 'The push is done.')
      : stop === 'asked' ? 'Stopping the push…'
      : creating ? 'Pushing the branch, then making the pull request.'
      : 'Pushing. A git hook or a sign-in window can make it take longer.',
  );
</script>

<div class="flex items-center gap-2" data-testid="push-under-way">
  <p class="min-w-0 flex-1 text-muted-foreground" role="status">{words}</p>
  {#if stop !== 'late'}
    <Button size="2xs" variant="subtle" onclick={() => prStore.stopPush(id)} busy={stop === 'asked'} title="Stop the push, with the git hooks it runs">Stop</Button>
  {/if}
</div>
