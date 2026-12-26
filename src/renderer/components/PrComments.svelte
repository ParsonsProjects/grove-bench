<script lang="ts">
  /**
   * The PR tab's comments, to read here and hand to the agent: one thread at
   * a time, or all that are open. Those on a line of code name it, with their
   * replies; resolved ones wait behind a button. Read as the tab opens and
   * when the PR gets new ones (prStore.loadComments).
   *
   * Anyone may comment on a public PR: their Markdown is shown with nothing
   * in it loading by itself (commentMarkdown), and those from outside the
   * repository are marked, here and to the agent.
   */
  import { untrack } from 'svelte';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import { prStore } from '../stores/pr.svelte.js';
  import { changesFocusStore } from '../stores/changesFocus.svelte.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { commentMarkdown, commentThreads, moreOnGitHub, threadSent, threadsToSend, type PrCommentThread } from '../lib/pr-comments.js';
  import { isTrustedAssociation } from '../lib/pr-watch.js';
  import { timeAgo } from '../lib/time-ago.js';
  import type { PrInfo } from '../../shared/types.js';
  import MarkdownBlock from './MarkdownBlock.svelte';
  import PrSection from './PrSection.svelte';

  let { sessionId, prInfo, canAgent, offerAll, sending, onsend, onsendall }: {
    sessionId: string;
    prInfo: PrInfo;
    /** The agent can take a turn now. */
    canAgent: boolean;
    /** Answering them isn't the next step, so sending all is offered here. */
    offerAll: boolean;
    sending: boolean;
    onsend: (thread: PrCommentThread) => void;
    onsendall: () => void;
  } = $props();

  let prOpen = $derived(prInfo.state === 'OPEN');
  let auto = $derived(prStore.getAuto(sessionId));
  let fresh = $derived(prStore.getAlerts(sessionId).find((a) => a.kind === 'new_comments'));

  $effect(() => {
    void prInfo;
    untrack(() => void prStore.loadComments(sessionId));
  });

  let read = $derived(prStore.getComments(sessionId));
  let list = $derived(read?.list ?? []);
  let threads = $derived(commentThreads(list));
  let open = $derived(threads.filter((t) => !t.resolved));
  let resolved = $derived(threads.filter((t) => t.resolved));
  let sent = $derived(new Set(prStore.getSentComments(sessionId)));
  let toSend = $derived(threadsToSend(list, sent));
  let showResolved = $state(false);

  let standing = $derived(
    read?.list == null ? (read?.failed ? "couldn't be read" : 'reading…')
      : open.length > 0 ? `${open.length} open`
      : resolved.length > 0 ? 'all resolved'
      : 'none yet',
  );

  /** A long comment shows its start until asked for the rest. */
  const isLong = (body: string) => body.length > 700 || body.split('\n').length > 14;
  let unfolded = $state<Record<string, boolean>>({});

  const AGENT_BUSY = 'The agent must be idle and running';
  let sendAllLabel = $derived(
    open.every((t) => threadSent(t, sent)) ? 'Send all again'
      : toSend.length < open.length ? `Send the other ${toSend.length}`
      : 'Send all to agent',
  );
</script>

{#snippet note()}
  {#if fresh}<Badge tone="warning" class="shrink-0" title="Since you last looked">{fresh.count} new</Badge>{/if}
{/snippet}

{#snippet card(thread: PrCommentThread)}
  {@const wasSent = threadSent(thread, sent)}
  <li class="flex flex-col gap-2 border border-border bg-card/40 px-3 py-2" data-testid="pr-comment">
    {#if thread.path}
      <div class="flex min-w-0 items-center gap-2 text-caption">
        <Button
          variant="link"
          size="inline"
          class="min-w-0 justify-start truncate"
          onclick={() => changesFocusStore.open(sessionId, { path: thread.path! })}
          title="Show {thread.path} in Changes"
        >{thread.path}{thread.line ? `:${thread.line}` : ''}</Button>
        {#if thread.outdated}<Badge tone="muted" class="shrink-0" title="The line it was on has changed since">outdated</Badge>{/if}
      </div>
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
            <Button variant="external" size="icon-2xs" class="ml-auto shrink-0" onclick={() => window.groveBench.openExternal(c.url!)} title="Open on GitHub, to reply" aria-label="Open {c.author}'s comment on GitHub">
              <ExternalLink />
            </Button>
          {/if}
        </div>
        <div class="min-w-0 break-words text-foreground {long && !unfolded[c.id] ? 'max-h-32 overflow-hidden [mask-image:linear-gradient(black_70%,transparent)]' : ''}">
          <MarkdownBlock content={commentMarkdown(c.body)} media={false} />
        </div>
        {#if long}
          <Button variant="link" size="inline" class="self-start" aria-expanded={!!unfolded[c.id]} onclick={() => { unfolded[c.id] = !unfolded[c.id]; }}>{unfolded[c.id] ? 'Show less' : 'Show all of it'}</Button>
        {/if}
      </div>
    {/each}
    {#if prOpen && !thread.resolved}
      <div class="flex items-center gap-2">
        <Button size="2xs" variant="subtle" onclick={() => onsend(thread)} disabled={!canAgent || sending} title={canAgent ? 'Send a turn asking the agent to address this' : AGENT_BUSY}>
          {wasSent ? 'Send again' : 'Send to agent'}
        </Button>
        {#if wasSent}<span class="text-caption text-muted-foreground">sent to the agent</span>{/if}
      </div>
    {/if}
  </li>
{/snippet}

<PrSection label="Comments" value={standing} {note} testid="pr-comments">
  {#if read?.failed}
    <p class="text-amber-500" role="status">
      Couldn't read the comments{read.list ? ', so these may be old' : ''}.
      <Button variant="link" size="inline" onclick={() => void prStore.loadComments(sessionId, true)}>Try again</Button>
    </p>
  {/if}
  {#if open.length > 0}
    <ul class="flex flex-col gap-2">{#each open as thread (thread.id)}{@render card(thread)}{/each}</ul>
  {/if}
  {#if moreOnGitHub(list)}
    <p class="text-muted-foreground">There are more than fit here. The rest are on GitHub.</p>
  {/if}
  {#if prOpen}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground">
      {#if offerAll && open.length > 1}
        <Button size="xs" variant="subtle" onclick={onsendall} disabled={!canAgent || sending} title={canAgent ? 'Send a turn asking the agent to address the open comments' : AGENT_BUSY}>
          {sending ? 'Fetching…' : sendAllLabel}
        </Button>
      {/if}
      <label class="flex cursor-pointer items-center gap-1.5 hover:text-foreground" title="When repository collaborators leave new review feedback, send a turn to address it. A busy thread gets it once it is free">
        <Checkbox class="size-3.5" checked={auto.addressReviews} onCheckedChange={(v) => prStore.setAuto(sessionId, { addressReviews: v === true })} />
        Address new comments automatically
      </label>
    </div>
  {/if}
  {#if resolved.length > 0}
    <Button variant="link" size="inline" class="self-start" aria-expanded={showResolved} onclick={() => { showResolved = !showResolved; }}>
      {showResolved ? 'Hide' : 'Show'} {resolved.length} resolved
    </Button>
    {#if showResolved}
      <ul class="flex flex-col gap-2 opacity-70">{#each resolved as thread (thread.id)}{@render card(thread)}{/each}</ul>
    {/if}
  {/if}
</PrSection>
