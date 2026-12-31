<script lang="ts">
  import { Button } from '$lib/components/ui/button/index.js';
  import FollowUpPriorityPicker from './FollowUpPriorityPicker.svelte';
  import { firstClick } from '../lib/first-click.js';
  import { formatAge } from '../../shared/format-age.js';
  import { followUpPriority, type FollowUp, type FollowUpPriority } from '../../shared/follow-ups.js';

  /**
   * A follow-up in the board's first column: work for a later thread, not
   * started yet. A dashed edge, like the new thread's mark in the sidebar:
   * nothing is running for it. Start thread opens the new thread with it as
   * the first message (draftStore.openFollowUp), as the drawer does. Done
   * and Close take it off the board (Close: it won't be done). Its
   * priority, on the right of the line over the buttons, can be changed
   * there; high gives the card an amber edge.
   */
  let { followUp, startedBefore, projectName, projectColor, showProject, onstart, ondone, onclose, onpriority }: {
    followUp: FollowUp;
    /** A thread was started from it and closed before the work was done. */
    startedBefore: boolean;
    projectName: string;
    projectColor: string | null;
    /** Off in a project's lane, which already names it. */
    showProject: boolean;
    onstart: () => void;
    ondone: () => void;
    onclose: () => void;
    onpriority: (priority: FollowUpPriority) => void;
  } = $props();

  const priority = $derived(followUpPriority(followUp));
  /** The line about it in full, for when there is no room. */
  const about = $derived([startedBefore && 'started before', formatAge(followUp.createdAt), followUp.fromLabel && `from ${followUp.fromLabel}`].filter(Boolean).join(' · '));
</script>

<!-- Focusable (tabindex -1): takes the keyboard when the card before it goes,
     rather than a button that would do the same to this one. -->
<article
  class="w-full min-w-0 flex flex-col gap-1 px-2 py-1.5 bg-card border border-dashed outline-none focus-visible:ring-1 focus-visible:ring-ring {priority === 'high' ? 'border-amber-500/50' : 'border-input'}"
  aria-label="Follow-up: {followUp.title}{priority === 'normal' ? '' : `, ${priority} priority`}"
  tabindex="-1"
  data-board-follow-up={followUp.id}
  data-board-item="follow-up:{followUp.id}"
>
  <h4 class="text-xs font-medium text-foreground line-clamp-2 break-words" title={followUp.title}>{followUp.title}</h4>
  {#if followUp.details}
    <p class="text-caption text-muted-foreground line-clamp-2 break-words" title={followUp.details}>{followUp.details}</p>
  {/if}
  <span class="flex items-center gap-1.5 min-w-0 text-caption text-muted-foreground">
    {#if showProject}
      {#if projectColor}<span class="w-1.5 h-1.5 shrink-0" style="background-color: {projectColor}" aria-hidden="true"></span>{/if}
      <span dir="auto" class="truncate max-w-[45%] shrink-0">{projectName}</span>
      <span class="text-muted-foreground/40" aria-hidden="true">·</span>
    {/if}
    <span class="truncate min-w-0" title={about}>
      {#if startedBefore}<span class="text-foreground/80">started before</span>{' · '}{/if}{formatAge(followUp.createdAt)}{#if followUp.fromLabel}{' · '}from {followUp.fromLabel}{/if}
    </span>
    <!-- Here, not with the buttons: in most windows there is no room for it
         beside them, and it would go on a line of its own. -->
    <span class="ml-auto shrink-0"><FollowUpPriorityPicker value={priority} title={followUp.title} onchange={onpriority} /></span>
  </span>
  <span class="flex flex-wrap items-center gap-1 pt-0.5">
    <Button
      variant="subtle-primary"
      size="2xs"
      onclick={onstart}
      title="Open a new thread with this follow-up as its first message, to look over and send"
    >{startedBefore ? 'Start another' : 'Start thread'}</Button>
    <Button variant="subtle" size="2xs" onclick={firstClick(ondone)} title="Mark it done: the work is finished">Done</Button>
    <Button
      variant="subtle"
      size="2xs"
      onclick={firstClick(onclose)}
      title="Close it without doing it: it isn't needed, or won't be done. You can reopen it in Follow-ups."
    >Close</Button>
  </span>
</article>
