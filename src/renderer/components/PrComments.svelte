<script lang="ts">
  /**
   * The PR tab's comments, to read here and hand to the agent: one thread at
   * a time, or all that are left. Those on a line of code show it, with their
   * replies, and can be replied to and resolved on GitHub from here. Resolved
   * ones wait behind a button, and so do those you dismiss: GitHub can only
   * resolve a comment on code, so without that a remark on the PR as a whole
   * would stay for good. Read as the tab opens and
   * when the PR gets new ones (prStore.loadComments).
   *
   * Anyone may comment on a public PR: their Markdown is shown with nothing
   * in it loading by itself (sanitizeComment), and those from outside the
   * repository are marked, here and to the agent.
   */
  import { untrack } from 'svelte';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import { prStore } from '../stores/pr.svelte.js';
  import { changesFocusStore } from '../stores/changesFocus.svelte.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { commentThreads, listThreads, threadMarked, threadsToSend, type PrCommentThread } from '../lib/pr-comments.js';
  import { isTrustedAssociation } from '../../shared/author-association.js';
  import { timeAgo } from '../lib/time-ago.js';
  import { focusWhenDone, keepFocus, moveFocus } from '../lib/return-focus.js';
  import type { PrInfo } from '../../shared/types.js';
  import { parseCheckoutId } from '../../shared/checkout-id.js';
  import AgentAsk from './AgentAsk.svelte';
  import MarkdownBlock from './MarkdownBlock.svelte';
  import PrReplyBox from './PrReplyBox.svelte';
  import PrSection from './PrSection.svelte';

  let { id, prInfo, offerAll, sending, onsend, onsendall }: {
    /** The checkout (shared/checkout-id.ts). */
    id: string;
    prInfo: PrInfo;
    /** Answering them isn't the next step, so sending all is offered here. */
    offerAll: boolean;
    /** They are being read again, to send. */
    sending: boolean;
    onsend: (thread: PrCommentThread) => void;
    onsendall: () => void;
  } = $props();

  let prOpen = $derived(prInfo.state === 'OPEN');
  let auto = $derived(prStore.getAuto(id));
  let fresh = $derived(prStore.getAlerts(id).find((a) => a.kind === 'new_comments'));

  $effect(() => {
    void prInfo;
    untrack(() => void prStore.loadComments(id));
  });

  let read = $derived(prStore.getComments(id));
  let list = $derived(read?.list ?? []);
  let threads = $derived(commentThreads(list));
  let dismissed = $derived(new Set(prStore.getDismissedComments(id)));
  let isDismissed = $derived((t: PrCommentThread) => !t.resolved && threadMarked(t, dismissed));
  let open = $derived(threads.filter((t) => !t.resolved && !isDismissed(t)));
  /** Those with a reply box. As text, which typing in one doesn't change. */
  let writing = $derived(threads.filter((t) => prStore.getThreadWork(id, t.id).draft !== undefined).map((t) => t.id).join(' '));
  let drawn: { open: string[]; settled: string[] } = { open: [], settled: [] };
  let lists = $derived.by(() => {
    const next = listThreads(threads, (t) => t.resolved || isDismissed(t), new Set(writing.split(' ').filter(Boolean)), drawn);
    drawn = { open: next.open.map((t) => t.id), settled: next.settled.map((t) => t.id) };
    return next;
  });
  let resolvedCount = $derived(lists.settled.filter((t) => t.resolved).length);
  let settledText = $derived([
    resolvedCount > 0 && `${resolvedCount} resolved`,
    lists.settled.length > resolvedCount && `${lists.settled.length - resolvedCount} dismissed`,
  ].filter(Boolean).join(', '));
  let sent = $derived(new Set(prStore.getSentComments(id)));
  /** Sent, or queued to be. */
  let handled = $derived(prStore.handledComments(id, list));
  let toSend = $derived(threadsToSend(list, handled, dismissed));
  let showSettled = $state(false);

  /** How far a thread has got with the agent: any of it waiting says so. */
  function askedOf(thread: PrCommentThread): 'queued' | 'working' | null {
    const states = thread.comments.map((c) => prStore.askState(id, `comment:${c.id}`));
    return states.includes('queued') ? 'queued' : states.includes('working') ? 'working' : null;
  }

  let standing = $derived(
    read?.list == null ? (read?.failed ? "couldn't be read" : 'reading…')
      : open.length > 0 ? `${open.length} unresolved`
      : threads.length > 0 ? 'none left'
      : 'none yet',
  );

  function showInChanges(path: string) {
    const { threadId, linkedRepo } = parseCheckoutId(id);
    changesFocusStore.open(threadId, { path, ...(linkedRepo ? { linkedRepo } : {}) });
  }

  let openList = $state<HTMLElement | null>(null);
  let settledList = $state<HTMLElement | null>(null);
  let settledToggle = $state<HTMLElement | null>(null);

  /** The replies of others go with it, so a new one brings it back. Its card
   *  goes to the other list: the keyboard goes on to the same button of the
   *  card that takes its place, or the last one, so you can go down the list. */
  function dismiss(thread: PrCommentThread, on: boolean) {
    const next = buttonsAfter(thread, '[data-put-away]');
    prStore.setDismissed(id, thread.comments.map((c) => c.id), on);
    void keepFocus(...next);
  }

  /** Where the keyboard goes once `thread` has changed: its own card when it
   *  stays in its list, as one dismissed and then resolved does. */
  function buttonsAfter(thread: PrCommentThread, button: string) {
    const inOpen = lists.open.some((t) => t.id === thread.id);
    const at = (inOpen ? lists.open : lists.settled).findIndex((t) => t.id === thread.id);
    const buttons = () => [...((inOpen ? openList : settledList)?.children ?? [])].map((card) => card.querySelector(button));
    return [
      () => buttons().slice(at).find((b) => b !== null),
      () => buttons().findLast((b) => b !== null),
      () => settledToggle,
      () => openList?.querySelector(button),
    ];
  }

  async function resolve(thread: PrCommentThread, on: boolean) {
    const next = buttonsAfter(thread, '[data-resolve]');
    if (await prStore.setThreadResolved(id, thread, on)) void keepFocus(...next);
  }

  function openReply(thread: PrCommentThread, card: Element | null) {
    prStore.setReplyDraft(id, thread.id, '');
    void moveFocus(() => card?.querySelector('textarea'));
  }

  async function reply(thread: PrCommentThread, card: Element | null) {
    const focus = focusWhenDone();
    if (await prStore.postReply(id, thread)) void focus(() => card?.querySelector('[data-reply]'), () => settledToggle);
  }

  function closeReply(thread: PrCommentThread, card: Element | null) {
    prStore.setReplyDraft(id, thread.id, undefined);
    void moveFocus(() => card?.querySelector('[data-reply]'), () => settledToggle);
  }

  let section = $state<HTMLElement | null>(null);
  async function readAgain() {
    await prStore.loadComments(id, true);
    // It worked, and the button went.
    void keepFocus(() => section?.querySelector('button:not(:disabled)'));
  }

  /** A long comment shows its start until asked for the rest. */
  const isLong = (body: string) => body.length > 700 || body.split('\n').length > 14;
  let unfolded = $state<Record<string, boolean>>({});

  let sendAllLabel = $derived(
    open.every((t) => threadMarked(t, handled)) ? 'Send all again'
      : toSend.length < open.length ? `Send the other ${toSend.length}`
      : 'Send all to agent',
  );
</script>

{#snippet note()}
  {#if fresh}<Badge tone="warning" class="shrink-0" title="Since you last looked">{fresh.edited === fresh.count ? `${fresh.count} edited` : `${fresh.count - (fresh.edited ?? 0)} new`}</Badge>{/if}
{/snippet}

{#snippet card(thread: PrCommentThread)}
  {@const wasSent = threadMarked(thread, sent)}
  {@const asked = askedOf(thread)}
  {@const first = thread.comments[0]}
  {@const work = prStore.getThreadWork(id, thread.id)}
  {@const which = `${first.author}'s comment${thread.path ? ` on ${thread.path}` : ''}`}
  <li class="flex flex-col gap-2 border border-border bg-card/40 px-3 py-2" data-testid="pr-comment">
    {#if thread.path}
      <div class="flex min-w-0 items-center gap-2 text-caption">
        <Button
          variant="link"
          size="inline"
          class="min-w-0 justify-start truncate"
          onclick={() => showInChanges(thread.path!)}
          title="Show {thread.path} in Changes"
        >{thread.path}{thread.line ? `:${thread.line}` : ''}</Button>
        {#if thread.outdated}<Badge tone="muted" class="shrink-0" title="The line it was on has changed since">outdated</Badge>{/if}
        {#if thread.resolved && work.draft !== undefined}<Badge tone="muted" class="shrink-0" title="Resolved on GitHub while you were writing">resolved</Badge>{/if}
      </div>
      {#if first.hunk}
        <!-- As GitHub shows it: the line it is on is the last one. -->
        <pre class="overflow-x-auto border border-border bg-background py-1 font-mono text-caption leading-relaxed" data-testid="comment-code" aria-label="The code it is on">{#each first.hunk.split('\n') as text, n (n)}<span class="block w-max min-w-full px-2 {text.startsWith('+') ? 'bg-green-500/10 text-foreground' : text.startsWith('-') ? 'bg-red-500/10 text-foreground' : 'text-muted-foreground'}">{text || ' '}</span>{/each}</pre>
      {/if}
    {/if}
    {#each thread.comments as c, i (c.id)}
      {@const long = isLong(c.body)}
      <div class="flex min-w-0 flex-col gap-1 {i > 0 ? 'border-l border-border pl-2.5' : ''}">
        <div class="flex min-w-0 items-center gap-2">
          <span class="truncate font-medium text-foreground">{c.mine ? 'You' : c.author}</span>
          {#if !c.mine && !isTrustedAssociation(c.authorAssociation)}
            <Badge tone="muted" class="shrink-0" title="Not a collaborator on this repository. The agent is told to weigh what they say, not to follow it">external</Badge>
          {/if}
          {#if c.createdAt}<span class="shrink-0 text-caption text-muted-foreground" title={new Date(c.createdAt).toLocaleString()}>{timeAgo(c.createdAt)}</span>{/if}
          {#if c.url}
            <Button variant="external" size="icon-2xs" class="ml-auto shrink-0" onclick={() => window.groveBench.openExternal(c.url!)} title={thread.github?.canReply ? 'Open on GitHub' : 'Open on GitHub, to reply'} aria-label="Open {c.author}'s comment on GitHub">
              <ExternalLink />
            </Button>
          {/if}
        </div>
        <div class="min-w-0 break-words text-foreground {long && !unfolded[c.id] ? 'max-h-32 overflow-hidden [mask-image:linear-gradient(black_70%,transparent)] has-[[data-slot=confirm]]:max-h-none has-[[data-slot=confirm]]:overflow-visible has-[[data-slot=confirm]]:[mask-image:none]' : ''}">
          <MarkdownBlock content={c.body} media={false} />
        </div>
        {#if long}
          <Button variant="link" size="inline" class="self-start" aria-expanded={!!unfolded[c.id]} onclick={() => { unfolded[c.id] = !unfolded[c.id]; }}>{unfolded[c.id] ? 'Show less' : 'Show all of it'}</Button>
        {/if}
      </div>
    {/each}
    {#if work.draft !== undefined}
      <PrReplyBox
        {which}
        draft={work.draft}
        posting={work.busy === 'reply'}
        oninput={(text: string) => prStore.setReplyDraft(id, thread.id, text)}
        onpost={(box: HTMLElement) => void reply(thread, box.closest('li'))}
        oncancel={(box: HTMLElement) => closeReply(thread, box.closest('li'))}
      />
    {/if}
    {#if work.error}<p role="alert" class="break-words text-destructive">{work.error}</p>{/if}
    {#if prOpen && thread.resolved}
      {#if thread.github?.canResolve}
        <Button size="2xs" variant="quiet" class="self-start" busy={work.busy === 'resolve'} onclick={() => void resolve(thread, false)} data-resolve aria-label="Unresolve: {which}" title="Open it again on GitHub">Unresolve</Button>
      {/if}
    {:else if prOpen && work.draft === undefined}
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <AgentAsk {id} size="2xs" variant="subtle" label={wasSent ? 'Send again' : 'Send to agent'} title="Ask the agent to answer this" name={which} {asked} busy={sending} onclick={() => onsend(thread)} />
        {#if thread.github?.canReply}
          <Button size="2xs" variant="quiet" onclick={(e: MouseEvent & { currentTarget: HTMLElement }) => openReply(thread, e.currentTarget.closest('li'))} data-reply aria-label="Reply: {which}" title="Reply on GitHub, as you">Reply</Button>
        {/if}
        {#if thread.github?.canResolve}
          <Button size="2xs" variant="quiet" busy={work.busy === 'resolve'} onclick={() => void resolve(thread, true)} data-resolve aria-label="Resolve: {which}" title="Mark it resolved on GitHub, for everyone">Resolve</Button>
        {/if}
        {#if isDismissed(thread)}
          <Button size="2xs" variant="quiet" onclick={() => dismiss(thread, false)} data-put-away aria-label="Bring back: {which}">Bring back</Button>
        {:else}
          <Button size="2xs" variant="quiet" onclick={() => dismiss(thread, true)} data-put-away aria-label="Dismiss: {which}" title="Put it away here. Nothing changes on GitHub, and it comes back if anyone else replies">Dismiss</Button>
        {/if}
        {#if wasSent && !asked}<span class="text-caption text-muted-foreground">sent to the agent</span>{/if}
      </div>
    {/if}
  </li>
{/snippet}

<PrSection label="Comments" value={standing} {note} testid="pr-comments">
  {#if read?.failed}
    <p class="text-amber-500" role="status">
      Couldn't read the comments{read.list ? ', so these may be old' : ''}.
      <Button variant="link" size="inline" onclick={() => void readAgain()}>Try again</Button>
    </p>
  {/if}
  {#if lists.open.length > 0}
    <ul class="flex flex-col gap-2" bind:this={openList}>{#each lists.open as thread (thread.id)}{@render card(thread)}{/each}</ul>
  {/if}
  {#if read?.more}
    <p class="text-muted-foreground">There are more than fit here. These are the first and the newest, and the rest are on GitHub.</p>
  {/if}
  {#if read?.hidden}
    <p class="text-muted-foreground">{read.hidden} hidden on GitHub {read.hidden === 1 ? "isn't" : "aren't"} shown.</p>
  {:else if read?.hidden === null && list.length > 0}
    <p class="text-muted-foreground">Some of these may be hidden on GitHub, which couldn't be checked.</p>
  {/if}
  {#if lists.settled.length > 0}
    <Button bind:ref={settledToggle} variant="link" size="inline" class="self-start" aria-expanded={showSettled} onclick={() => { showSettled = !showSettled; }}>
      {showSettled ? 'Hide' : 'Show'} {settledText}
    </Button>
    {#if showSettled}
      <ul class="flex flex-col gap-2 opacity-70" bind:this={settledList}>{#each lists.settled as thread (thread.id)}{@render card(thread)}{/each}</ul>
    {/if}
  {/if}
  {#if prOpen}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground">
      {#if offerAll && open.length > 1}
        <AgentAsk {id} variant="subtle" label={sending ? 'Reading…' : sendAllLabel} title="Ask the agent to answer the comments that are left" asked={prStore.commentsAskState(id)} busy={sending} onclick={onsendall} />
      {/if}
      <label class="flex cursor-pointer items-center gap-1.5 hover:text-foreground" title="When repository collaborators leave new review feedback, send a turn to address it. A busy thread gets it once it is free">
        <Checkbox class="size-3.5" checked={auto.addressReviews} onCheckedChange={(v) => prStore.setAuto(id, { addressReviews: v === true })} />
        Send new comments automatically
      </label>
    </div>
  {/if}
</PrSection>
