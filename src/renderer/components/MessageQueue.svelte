<script lang="ts">
  /**
   * What waits to go to the agent, stacked at the end of the thread where it
   * will land: steers on their way into the running turn, then the queue.
   * OutputPanel keeps it at the foot of a short thread.
   */
  import { messageStore } from '../stores/messages.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { store as sessionStore } from '../stores/sessions.svelte.js';
  import { keepFocus, moveFocus } from '../lib/return-focus.js';
  import { formatResetTime } from '../lib/reset-time.js';
  import { secondsLeft, steerClock } from '../lib/queue-summary.svelte.js';
  import XIcon from '@lucide/svelte/icons/x';
  import ChevronUpIcon from '@lucide/svelte/icons/chevron-up';
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
  import MergeIcon from '@lucide/svelte/icons/merge';
  import Trash2Icon from '@lucide/svelte/icons/trash-2';

  let { sessionId }: { sessionId: string } = $props();

  let queue = $derived(messageStore.getShownQueue(sessionId));
  let saved = $derived(messageStore.queueSavedBySession[sessionId]);
  let paused = $derived(messageStore.isQueuePaused(sessionId));
  // Paused by a plan's usage limit: it can resume by itself at the reset.
  let limitReset = $derived(messageStore.queueLimitReset(sessionId));
  let resumeAt = $derived(messageStore.getQueueResumeAt(sessionId));
  // A turn Grove Bench cut off waits above (CutOffBlock): Continue sends
  // the queue after it.
  let cutOff = $derived(messageStore.openCutOff(sessionId) !== null);
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  let edit = $derived(messageStore.getQueuedEdit(sessionId));
  let undo = $derived(messageStore.getQueueUndo(sessionId));
  let mergeBlocker = $derived(messageStore.queueMergeBlocker(sessionId));
  let steers = $derived(messageStore.getSteers(sessionId));
  // Send now steers a queued message into the running turn, for an agent
  // that can take one (Claude). Others keep it queued.
  let canSteer = $derived(agentsStore.declares(sessionStore.sessions.find((s) => s.id === sessionId)?.agentType, 'steering'));
  let summary = $derived(
    [steers.length > 0 ? `${steers.length} steering` : '', queue.length > 0 ? `${queue.length} queued` : ''].filter(Boolean).join(' · '),
  );

  const clock = steerClock(() => sessionId);

  /** How many of a long queue show at first, to keep the agent's reply in view. */
  const SHOWN = 5;
  let showAll = $state(false);
  // The one being edited shows wherever it is.
  let shown = $derived(showAll || (edit && edit.position > SHOWN) ? queue : queue.slice(0, SHOWN));

  let root = $state<HTMLElement | null>(null);
  const rows = () => [...(root?.querySelectorAll<HTMLElement>('[data-queued]') ?? [])];
  const rowOf = (id: string) => rows().find((r) => r.dataset.queued === id);
  const nameOf = (button: Element) => button.getAttribute('aria-label') ?? button.textContent?.trim();
  /** The button with this name, or the first one: a row's own text. */
  function buttonIn(el: Element | undefined | null, name?: string | null): HTMLElement | undefined {
    const all = [...(el?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])];
    return name ? all.find((b) => nameOf(b) === name) : all[0];
  }

  // A message leaves the queue when it's removed, sent or merged, and also
  // by itself once the agent is free. If the keyboard was on it, it goes to
  // the same button of the message that took its place, then to the message box.
  $effect.pre(() => {
    void [queue.map((q) => q.id), steers.map((s) => s.phase), undo, paused, isRunning];
    const at = document.activeElement;
    const list = at && root?.contains(at) ? at.closest('[data-testid="message-queue"]') : null;
    if (!at || !root?.contains(at)) return;
    // Undo: nothing takes its place.
    if (!list || at.closest('[role="status"]')) { void keepFocus(); return; }
    const name = nameOf(at);
    const row = at.closest<HTMLElement>('[data-queued]');
    const id = row?.dataset.queued ?? '';
    const index = row ? rows().indexOf(row) : 0;
    const inPlace = () => rows()[Math.min(index, rows().length - 1)];
    void keepFocus(
      () => buttonIn(rowOf(id), name),
      () => row && buttonIn(inPlace(), name),
      () => buttonIn(inPlace()),
    );
  });

  /** Move a message, with the keyboard still on it: at the end of the queue
   *  the button pressed is off, so it goes to the other one. */
  function move(id: string, by: -1 | 1) {
    messageStore.moveQueuedMessage(sessionId, id, by);
    if (queue.findIndex((m) => m.id === id) >= SHOWN) showAll = true;
    const [same, other] = by === -1 ? ['Move up', 'Move down'] : ['Move down', 'Move up'];
    void moveFocus(() => buttonIn(rowOf(id), same), () => buttonIn(rowOf(id), other));
  }

  /** The message shown in full. The others show their first line. */
  let openId = $state<string | null>(null);

  function firstLine(text: string): string {
    const line = text.split('\n')[0].trim();
    return line || text.trim();
  }

  /** How many lines a message has past its first. */
  function moreLines(text: string): number {
    return text.trim().split('\n').length - 1;
  }
</script>

<!-- In the stack rather than over it: the scroller would cut a toast off. -->
{#snippet undone()}
  <span class="inline-flex items-center gap-2" role="status">
    {undo?.label}
    <Button size="2xs" variant="subtle-primary" onclick={() => messageStore.undoQueueChange(sessionId)}>Undo</Button>
  </span>
{/snippet}

<!-- Not selectable: a comment or bookmark needs a message in the thread. -->
<div class="select-none" bind:this={root}>
  {#if queue.length > 0 || steers.length > 0}
    <div class="pt-5 pb-1" role="group" aria-label="Waiting to be sent" data-testid="message-queue">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground mb-1.5">
        <span>
          {summary}
          {#if queue.length > 0 && resumeAt !== null}
            · resumes {formatResetTime(resumeAt / 1000)}
          {:else if queue.length > 0 && paused}
            <span class="text-amber-500">· paused</span>{#if limitReset !== null}, limit resets {formatResetTime(limitReset)}{/if}
          {:else if queue.length > 0 && isRunning && !undo}
            · sends when the agent is free
          {/if}
        </span>
        {#if undo}<span>·</span>{@render undone()}{/if}
        <span class="flex-1"></span>
        {#if cutOff && paused && queue.length > 0}
          <span class="text-caption">Goes after the cut-off turn is continued</span>
        {/if}
        <div class="flex items-center gap-1">
          {#if resumeAt !== null || limitReset !== null}
            <Button
              variant={resumeAt === null ? 'subtle-primary' : 'subtle'}
              size="2xs"
              onclick={() => (resumeAt === null ? messageStore.resumeQueueAtReset(sessionId) : messageStore.keepQueuePaused(sessionId))}
              title={resumeAt === null
                ? 'Send them by themselves, one turn each, once your plan\'s usage limit resets. Grove Bench has to be running then.'
                : 'Don\'t send them by themselves: wait for Resume'}
            >{resumeAt === null ? 'Resume at reset' : 'Keep paused'}</Button>
          {/if}
          {#if paused}
            <Button
              variant={limitReset === null ? 'subtle-primary' : 'subtle'}
              size="2xs"
              onclick={() => messageStore.resumeQueue(sessionId)}
              title="Send the queued messages again, one turn each"
            >Resume</Button>
          {/if}
          <!-- One message has its own Remove; these are for two or more. -->
          {#if queue.length > 1}
            <Button
              variant="subtle"
              size="2xs"
              onclick={() => messageStore.mergeQueue(sessionId)}
              disabled={mergeBlocker !== null}
              title={mergeBlocker ?? 'Merge the queued messages into one, so they go in a single turn'}
            ><MergeIcon />Merge</Button>
            <Button
              variant="outline-destructive"
              size="2xs"
              onclick={() => messageStore.clearQueue(sessionId)}
              title="Remove every queued message. You can undo it."
            ><Trash2Icon />Clear queue</Button>
          {/if}
        </div>
      </div>
      <ul class="border-l-2 border-dashed border-primary/60 bg-primary/4 divide-y divide-border/60">
        {#each steers as steer (steer.id)}
          <li class="flex items-center gap-2 text-xs px-3 py-1.5" data-testid="steer-row">
            <Pulse size="xs" class="mx-0.5" />
            <span dir="auto" class="min-w-0 flex-1 truncate text-sm text-foreground/90" title={steer.displayText}>{firstLine(steer.displayText)}</span>
            {#if steer.phase === 'holding'}
              <span class="text-muted-foreground shrink-0 tabular-nums">Sending in {secondsLeft(steer.sendAt, clock.now)}s</span>
              <Button
                variant="link"
                size="inline"
                onclick={() => { messageStore.takeBackSteer(sessionId, steer.id); void keepFocus(); }}
                title="Put it back in the message box"
              >Take back</Button>
            {:else}
              <span class="text-muted-foreground shrink-0" title="The agent reads it after its current tool call. It can't be taken back now.">Sent · not read yet</span>
            {/if}
          </li>
        {/each}
        {#each shown as item, i (item.id)}
          {@const open = openId === item.id}
          {@const more = moreLines(item.displayText)}
          {@const editing = edit?.id === item.id}
          <li
            data-queued={item.id}
            class="flex {open ? 'items-start' : 'items-center'} gap-2 text-xs px-3 py-1.5 {editing ? 'bg-accent' : ''}"
          >
            <span class="text-primary/60 text-sm shrink-0" aria-hidden="true">&gt;</span>
            <button
              type="button"
              dir="auto" class="min-w-0 flex-1 text-left text-sm cursor-pointer {open ? 'whitespace-pre-wrap break-words max-h-48 overflow-y-auto' : 'truncate'} {item.isCommand ? 'font-mono text-primary' : 'text-muted-foreground hover:text-foreground'}"
              onclick={() => (openId = open ? null : item.id)}
              aria-expanded={more > 0 ? open : undefined}
              title={open ? 'Show the first line only' : item.displayText}
            >{open ? item.displayText.trim() : firstLine(item.displayText)}</button>
            {#if !open && more > 0}
              <span class="text-muted-foreground shrink-0">+{more} {more === 1 ? 'line' : 'lines'}</span>
            {/if}
            {#if item.images?.length}
              <span class="text-muted-foreground shrink-0">{item.images.length} image{item.images.length === 1 ? '' : 's'}</span>
            {/if}
            {#if item.files?.length}
              <span class="text-muted-foreground shrink-0">{item.files.length} file{item.files.length === 1 ? '' : 's'}</span>
            {/if}
            {#if item.lost}
              <Badge tone="warning" title="Not attached any more: {item.lost.join(', ')}. There wasn't room to save {item.lost.length === 1 ? 'it' : 'them'} when Grove Bench closed. Edit the message to attach {item.lost.length === 1 ? 'it' : 'them'} again.">files gone</Badge>
            {/if}
            {#if item.notRead}
              <Badge tone="muted" title="The agent stopped before it read this message">not read</Badge>
            {:else if item.turnedAway}
              <Badge tone="muted" title="Your plan's usage limit was reached before the agent began on this message. It goes again when the queue resumes.">usage limit</Badge>
            {:else if item.continued}
              <Badge tone="muted" title="Continue on the cut-off turn: it goes once the agent is ready">continue</Badge>
            {/if}
            {#if editing}
              <span class="text-primary shrink-0">editing</span>
            {/if}
            {#if !isRunning}
              <Button
                variant="link"
                size="inline"
                onclick={() => messageStore.sendQueuedNow(sessionId, item.id)}
                title="Send it now as the next message"
              >Send</Button>
            {:else if canSteer}
              {@const steerable = messageStore.canSteerQueued(item)}
              <Button
                variant="link"
                size="inline"
                onclick={() => messageStore.steerQueued(sessionId, item.id)}
                disabled={!steerable}
                title={steerable
                  ? 'Steer it into this turn: the agent reads it after its current tool call'
                  : item.isCommand ? "A command can't be steered: it waits for the turn to end" : item.turnedAway ? 'It waits for the turn to end' : "Messages with images or files can't be steered: it waits for the turn to end"}
              >Send now</Button>
            {/if}
            <Button
              variant="quiet"
              size="inline"
              onclick={() => messageStore.editQueuedMessage(sessionId, item.id)}
              title="Edit it in the message box. It keeps its place."
            >Edit</Button>
            <Button
              variant="quiet"
              size="icon-2xs"
              onclick={() => move(item.id, -1)}
              disabled={i === 0}
              class="-my-0.5"
              title="Move up"
              aria-label="Move up"
            ><ChevronUpIcon /></Button>
            <Button
              variant="quiet"
              size="icon-2xs"
              onclick={() => move(item.id, 1)}
              disabled={i === queue.length - 1}
              class="-my-0.5"
              title="Move down"
              aria-label="Move down"
            ><ChevronDownIcon /></Button>
            <Button
              variant="quiet-destructive"
              size="icon-2xs"
              onclick={() => messageStore.removeQueuedMessage(sessionId, item.id)}
              class="-my-0.5"
              title="Remove from queue"
              aria-label="Remove queued message"
            ><XIcon /></Button>
          </li>
        {/each}
      </ul>
      {#if saved === 'text'}
        <p class="mt-1.5 text-xs text-muted-foreground" role="status">Some files here are too big to save, so they won't be there if Grove Bench closes before the agent gets them. The text will be.</p>
      {:else if saved === 'none'}
        <p class="mt-1.5 text-xs text-destructive" role="status">There isn't room to save what waits here, so it will be lost if Grove Bench closes before the agent gets it.</p>
      {/if}
      {#if queue.length > SHOWN && !(edit && edit.position > SHOWN)}
        <Button variant="link" size="inline" class="mt-1.5 text-xs" onclick={() => (showAll = !showAll)}>
          {showAll ? `Show the first ${SHOWN}` : `Show all ${queue.length}`}
        </Button>
      {/if}
    </div>
  {:else if undo}
    <div class="pt-5 pb-1 text-xs text-muted-foreground">{@render undone()}</div>
  {/if}
</div>
