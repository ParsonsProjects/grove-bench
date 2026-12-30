<script lang="ts">
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { visibleCode } from '../lib/visible-text.js';
  import type { CommentActions, CommentPlace, ReviewComment, ReviewDraft } from '../lib/diff-types.js';

  /** A line comment, or the open box of a new one or of one being changed. */
  let {
    comment,
    draft,
    place,
    file,
    actions,
  }: {
    /** Absent for a new comment's box. */
    comment?: ReviewComment;
    /** The open box, if there is one. */
    draft?: ReviewDraft;
    /** Where its lines are now. Not `here`, it isn't under them, so it quotes them. */
    place: CommentPlace;
    /** Names the file, for a card shown without it. */
    file?: string;
    actions?: CommentActions;
  } = $props();

  let lines = $derived(comment ?? draft);
  let range = $derived.by(() => {
    const at = place.at === 'here' ? place : lines;
    if (!at) return '';
    return at.startLine === at.endLine ? `${at.startLine}` : `${at.startLine}–${at.endLine}`;
  });

  function keydown(e: KeyboardEvent, open: ReviewDraft) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); actions?.save(open); }
    else if (e.key === 'Escape') { e.preventDefault(); actions?.cancel(open); }
  }
</script>

{#snippet quote()}
  {#if place.at !== 'here' && lines}
    {#if draft && place.at === 'changed'}
      <p class="text-foreground/90">The code changed since you opened this. Your comment goes with the code as it was:</p>
    {:else}
      <p class="text-muted-foreground">{place.at === 'changed' ? 'The code it was written on:' : "The code it's on, which isn't shown here:"}</p>
    {/if}
    <pre class="max-h-32 overflow-y-auto border-l-2 border-border px-2 py-0.5 font-mono whitespace-pre-wrap break-all text-muted-foreground">{visibleCode(lines.snippet)}</pre>
  {/if}
{/snippet}

{#snippet box(open: ReviewDraft)}
  <textarea
    bind:value={() => open.body, (body: string) => actions?.type(open, body)}
    onkeydown={(e) => keydown(e, open)}
    data-draft={open.id}
    rows="2"
    aria-label={comment ? 'Edit comment' : 'Review comment'}
    placeholder={comment ? undefined : 'What should the agent change here?'}
    class="w-full text-xs bg-background/60 border border-border/50 px-2 py-1 placeholder:text-muted-foreground focus:outline-none focus:border-primary resize-y"
  ></textarea>
  <div class="flex items-center gap-1 justify-end">
    <span class="text-micro text-muted-foreground mr-auto">Ctrl+Enter to {comment ? 'save' : 'add'}</span>
    <Button size="2xs" variant="subtle" onclick={() => actions?.cancel(open)}>Cancel</Button>
    <Button size="2xs" onclick={() => actions?.save(open)} disabled={!open.body.trim()}>{comment ? 'Save' : 'Add comment'}</Button>
  </div>
{/snippet}

{#if comment}
  <div data-review-comment class="my-1 mx-2 border border-primary/30 bg-card/80 text-xs font-sans">
    <div class="flex items-center gap-2 px-2 py-1 border-b border-border/40 text-micro text-muted-foreground">
      <span class="break-all">{#if file}<span class="text-foreground/80">{visibleCode(file)}</span>, line{:else}Line{/if} {range}{comment.side === 'old' ? ' (removed)' : ''}</span>
      {#if place.at === 'changed'}<Badge tone="warning" title="The code changed since this comment">outdated</Badge>{/if}
      <span class="ml-auto flex items-center gap-2">
        {#if !draft}<Button size="inline" variant="quiet" onclick={() => actions?.edit(comment)}>edit</Button>{/if}
        <Button size="inline" variant="quiet-destructive" onclick={() => actions?.remove(comment)}>delete</Button>
      </span>
    </div>
    <div class="px-2 py-1.5 space-y-1">
      {@render quote()}
      {#if draft}
        {@render box(draft)}
      {:else}
        <div class="whitespace-pre-wrap text-foreground/90">{comment.body}</div>
      {/if}
    </div>
  </div>
{:else if draft}
  <div data-review-composer class="my-1 mx-2 border border-primary/50 bg-card text-xs font-sans p-2 space-y-1">
    <div class="text-micro text-muted-foreground break-all">
      Comment on {#if file}<span class="text-foreground/80">{visibleCode(file)}</span>{', '}{/if}line {range}{draft.side === 'old' ? ' (removed)' : ''}
      {#if place.at === 'here'}<span>· shift-click another line's + to extend</span>{/if}
    </div>
    {@render quote()}
    {@render box(draft)}
  </div>
{/if}
