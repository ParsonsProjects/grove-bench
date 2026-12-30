<script lang="ts">
  import { messageStore } from '../stores/messages.svelte.js';
  import { threadCommentStore, type ThreadComment } from '../stores/threadComments.svelte.js';
  import { commentReply, inThreadOrder } from '$lib/thread-comment-reply.js';
  import { keepFocus } from '$lib/return-focus.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import XIcon from '@lucide/svelte/icons/x';

  // Comments made on passages of the thread (OutputPanel), above the message
  // box: they go with the next message sent, each passage quoted with its
  // comment under it.
  let { sessionId, comments }: { sessionId: string; comments: ThreadComment[] } = $props();

  let ordered = $derived(inThreadOrder(comments, messageStore.getMessages(sessionId)));

  function firstLine(text: string): string {
    return text.trim().split('\n')[0].trim();
  }

  function show(comment: ThreadComment) {
    messageStore.showThread(sessionId);
    threadCommentStore.requestOpen(sessionId, comment.id);
  }

  /** Into the message box as text, to edit before sending, with what's
   *  typed in a comment box still open in the thread. */
  function toPrompt() {
    threadCommentStore.saveDraft(sessionId);
    const list = inThreadOrder(threadCommentStore.list(sessionId), messageStore.getMessages(sessionId));
    messageStore.appendToPrompt(sessionId, commentReply(list, ''));
    threadCommentStore.removeMany(sessionId, list.map((c) => c.id));
    void keepFocus();
  }

  let listEl = $state<HTMLElement>();
  /** On to the next comment's Delete, or the last's; with none left, the
   *  message box. */
  function remove(comment: ThreadComment, at: number) {
    threadCommentStore.remove(sessionId, comment.id);
    void keepFocus(() => {
      const left = listEl?.querySelectorAll('[data-delete-comment]');
      return left?.[Math.min(at, left.length - 1)];
    });
  }
</script>

<div class="px-4 pt-2 min-h-13.5 shrink-[4] flex flex-col" data-testid="thread-comments">
  <div class="flex items-center gap-2 text-xs text-muted-foreground mb-1 shrink-0">
    <span>
      {comments.length === 1 ? '1 comment' : `${comments.length} comments`} · sent with your next message
    </span>
    <span class="flex-1"></span>
    <Button
      variant="subtle"
      size="2xs"
      onclick={toPrompt}
      title="Put the comments in the message box as text, to edit before sending"
    >To prompt</Button>
  </div>
  <ul bind:this={listEl} class="flex flex-col gap-1 min-h-6.5 max-h-32 overflow-y-auto">
    {#each ordered as comment, i (comment.id)}
      <li class="shrink-0 flex items-center gap-2 text-xs border border-border/70 border-l-2 border-l-status-attention bg-card/60 px-2 py-1">
        <button
          type="button"
          class="min-w-0 flex-1 flex items-baseline gap-2 text-left cursor-pointer"
          onclick={() => show(comment)}
          title="Show it in the thread"
        >
          <span class="min-w-0 max-w-[40%] shrink-0 truncate italic text-muted-foreground">“{firstLine(comment.passage)}”</span>
          <span class="min-w-0 flex-1 truncate text-foreground/90">{firstLine(comment.body)}</span>
        </button>
        <Button
          variant="quiet-destructive"
          size="icon-2xs"
          onclick={() => remove(comment, i)}
          data-delete-comment
          class="-my-0.5"
          title="Delete this comment"
          aria-label="Delete comment"
        ><XIcon /></Button>
      </li>
    {/each}
  </ul>
</div>
