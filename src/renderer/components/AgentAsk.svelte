<script lang="ts">
  /**
   * A button that asks the agent for something from the PR tab. The ask is a
   * message in the thread: sent now, or queued while the agent works. Once
   * asked, it says where that has got to, so nothing is sent twice.
   */
  import { Button } from '$lib/components/ui/button/index.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { threadOf } from '../../shared/checkout-id.js';

  let { id, label, title, name, asked, onclick, size = 'xs', variant = 'default', busy: reading = false, next = false }: {
    /** The checkout it is about (shared/checkout-id.ts). */
    id: string;
    label: string;
    /** What the message asks for. */
    title: string;
    /** The accessible name, where several read the same ("Send to agent"). */
    name?: string;
    /** prStore.askState of what it asks. */
    asked: 'queued' | 'working' | null;
    onclick: () => void;
    size?: 'xs' | '2xs';
    variant?: 'default' | 'subtle';
    /** What it sends is still being read. */
    busy?: boolean;
    /** The tab's next step: F6 into the tab goes to it. */
    next?: boolean;
  } = $props();

  let canAsk = $derived(prStore.canAsk(id));
  let busy = $derived(messageStore.getIsRunning(threadOf(id)));
  let text = $derived(asked === 'queued' ? 'Queued' : asked === 'working' ? 'The agent is on it' : label);
  let hint = $derived(
    asked === 'queued' ? 'Over the message box: it goes when the agent is free. Remove it there to take it back'
      : asked === 'working' ? 'The agent is working on this now'
      : !canAsk ? "The thread's agent isn't running, so it can't be asked"
      : busy ? `${title}. The agent is working, so it goes in the queue`
      : title,
  );
</script>

<Button {size} {variant} {onclick} disabled={!canAsk} busy={reading || asked !== null} title={hint} aria-label={name ? `${text}: ${name}` : undefined} data-region-focus={next ? '' : undefined} class="disabled:cursor-not-allowed aria-disabled:cursor-not-allowed">{text}</Button>
