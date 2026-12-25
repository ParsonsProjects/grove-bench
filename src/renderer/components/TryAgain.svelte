<script lang="ts">
  import RotateCcwIcon from '@lucide/svelte/icons/rotate-ccw';
  import { Button } from '$lib/components/ui/button/index.js';
  import { messageStore } from '../stores/messages.svelte.js';

  /** Under the error the thread's last turn ended with, until the thread
   *  moves on: asks the agent to pick up where it stopped. */
  let { sessionId, messageId }: { sessionId: string; messageId: string } = $props();
</script>

{#if messageStore.failedTurn(sessionId)?.id === messageId}
  <Button
    variant="subtle-primary"
    size="xs"
    class="mt-1.5"
    title="Ask the agent to check where it got to and carry on"
    onclick={() => messageStore.tryAgain(sessionId)}
  >
    <RotateCcwIcon />
    Try again
  </Button>
{/if}
