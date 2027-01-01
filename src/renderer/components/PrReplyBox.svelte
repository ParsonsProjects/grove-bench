<script lang="ts">
  /** The box for a reply to a PR comment. What is typed is kept in prStore,
   *  so closing the tab doesn't lose it. */
  import { Button } from '$lib/components/ui/button/index.js';
  import { Textarea } from '$lib/components/ui/textarea/index.js';
  import { MAX_COMMENT_CHARS } from '../../shared/types.js';

  let { which, draft, posting, oninput, onpost, oncancel }: {
    /** The comment it answers, for its name. */
    which: string;
    draft: string;
    posting: boolean;
    oninput: (text: string) => void;
    onpost: (box: HTMLElement) => void;
    oncancel: (box: HTMLElement) => void;
  } = $props();

  let box = $state<HTMLElement | null>(null);

  function onkeydown(e: KeyboardEvent) {
    if (e.isComposing || !box) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (draft.trim() && !posting) onpost(box);
    } else if (e.key === 'Escape') {
      // Only the box, not the panel. What is written stays until Cancel.
      e.stopPropagation();
      e.preventDefault();
      if (!draft.trim()) oncancel(box);
    }
  }
</script>

<div bind:this={box} class="flex flex-col gap-1.5">
  <Textarea
    value={draft}
    oninput={(e: Event & { currentTarget: HTMLTextAreaElement }) => oninput(e.currentTarget.value)}
    {onkeydown}
    readonly={posting}
    maxlength={MAX_COMMENT_CHARS}
    rows={3}
    class="text-xs md:text-xs"
    aria-label="Your reply to {which}"
  />
  <div class="flex items-center gap-2">
    <Button size="2xs" variant="subtle-primary" busy={posting} disabled={!draft.trim()} onclick={() => { if (box) onpost(box); }} title="Post it on GitHub, as you (Ctrl+Enter)">{posting ? 'Posting…' : 'Post reply'}</Button>
    <Button size="2xs" variant="quiet" disabled={posting} onclick={() => { if (box) oncancel(box); }}>Cancel</Button>
  </div>
</div>
