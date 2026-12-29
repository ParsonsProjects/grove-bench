<script lang="ts">
  import MarkdownBlock from './MarkdownBlock.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { isPreviewableMarkdown } from '../lib/markdown-detect.js';
  import MessageActionsButton from './MessageActionsButton.svelte';
  import { messageActions } from '$lib/message-actions.js';
  import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';

  /** `sessionId`: the thread, so images and links to its worktree's files work. */
  let { content, sessionId, msgId }: { content: string; sessionId?: string; msgId?: string } = $props();

  /** The Message actions menu is here, and has this block's Focus button in
   *  it: one Tab stop a message is enough, so the button leaves that to it. */
  const inMenu = messageActions() !== undefined;

  // Only document-like responses (plans, reports, audits) earn the affordance.
  let previewable = $derived(isPreviewableMarkdown(content));
</script>

<div class="py-1 text-sm text-foreground relative group/atb">
  {#if previewable}
    <Button
      variant="subtle"
      size="2xs"
      onclick={() => markdownPreviewStore.show(content, 'Agent response', sessionId)}
      tabindex={inMenu && msgId ? -1 : undefined}
      class="absolute right-0 top-1 z-10 bg-card opacity-0 group-hover/atb:opacity-100 focus-visible:opacity-100"
      title="Read this response in the Focus panel, beside the thread"
    >
      <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
      Focus
    </Button>
  {/if}
  <MarkdownBlock {content} {sessionId} />
  <!-- At the end, clear of a code block's own copy button at the top. -->
  {#if msgId}<MessageActionsButton {msgId} class="absolute right-0 bottom-0 z-10 bg-card group-hover/atb:opacity-100" />{/if}
</div>
