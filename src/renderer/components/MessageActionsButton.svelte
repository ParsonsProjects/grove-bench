<script module lang="ts">
  import { buttonVariants } from '$lib/components/ui/button/button.svelte';

  // Every message has one, so it is a plain button with the kit's look, worked
  // out once. As a Button with an icon component, it nearly doubled the time a
  // page of short messages takes to draw in the tests.
  // (ESLint can't see a component's own exports, hence the type.)
  const look = buttonVariants as (of: { variant: 'quiet'; size: 'icon-2xs' }) => string;
  const LOOK = `${look({ variant: 'quiet', size: 'icon-2xs' })} opacity-0 focus-visible:opacity-100`;
</script>

<script lang="ts">
  import { messageActions } from '$lib/message-actions.js';

  /** A message's one Tab stop: opens what the right-click menu has for the
   *  whole message, with Comment and Bookmark, which otherwise need text
   *  selected with the mouse. Shown on hover (the parent's class says whose)
   *  and when the keyboard is on it. */
  let { msgId, class: className = '' }: { msgId: string; class?: string } = $props();

  const open = messageActions();
</script>

{#if open}
  <button
    type="button"
    class="{LOOK} {className}"
    data-message-actions={msgId}
    aria-haspopup="menu"
    title="Message actions"
    aria-label="Message actions"
    onclick={(e) => open(msgId, e.currentTarget)}
  ><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg></button>
{/if}
