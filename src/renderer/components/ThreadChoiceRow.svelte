<script lang="ts">
  /** A thread in the lists that attach one: its name, its project when it's
   *  another one, and when it was last used. */
  import MessageSquareIcon from '@lucide/svelte/icons/message-square';
  import { formatAge } from '../../shared/format-age.js';
  import type { ThreadChoice } from '$lib/prompt-references.js';

  let { thread }: { thread: ThreadChoice } = $props();
</script>

<MessageSquareIcon class="size-3 text-muted-foreground" aria-hidden="true" />
<span dir="auto" class="min-w-0 truncate text-foreground">{thread.label}</span>
{#if thread.project}<span class="shrink-0 text-muted-foreground">{thread.project}</span>{/if}
<span class="ms-auto shrink-0 text-muted-foreground">{formatAge(thread.at)}</span>
