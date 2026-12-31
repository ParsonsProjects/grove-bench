<script lang="ts">
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { nameList } from '../lib/name-list.js';
  import type { FollowUp } from '../../shared/follow-ups.js';

  /** Offers, where a rewind asks first, to reopen the follow-ups whose work it
   *  takes back (lib/rewind-follow-ups.ts). Nothing when there are none. */
  let { followUps, checked = $bindable(true) }: { followUps: readonly FollowUp[]; checked?: boolean } = $props();

  const id = $props.id();
  const text = $derived.by(() => {
    const done = followUps.filter((f) => f.doneAt !== undefined).length;
    const what = done === followUps.length ? 'marked done' : done === 0 ? 'closed' : 'marked done or closed';
    return `Reopen ${followUps.length === 1 ? 'the follow-up' : `the ${followUps.length} follow-ups`} this thread ${what} since then: ${nameList(followUps.map((f) => f.title), 2)}`;
  });
</script>

{#if followUps.length > 0}
  <div class="flex basis-full items-start gap-2 text-xs text-foreground">
    <Checkbox bind:checked {id} />
    <label for={id} class="line-clamp-2 min-w-0 cursor-pointer select-none break-words" title={followUps.map((f) => f.title).join('\n')}>{text}</label>
  </div>
{/if}
